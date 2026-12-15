/**
 * CoC Stats Worker
 * - Serves the static dashboard from ./public (via the ASSETS binding)
 * - Serves JSON from D1 under /api/*
 * - Collects fresh data from the Clash of Clans API on the hourly cron
 */
import { collect, warDeadlineSoon } from './collect.js';
import { ensureSchema } from './schema.js';
import { setMeta, getMeta, tryLease } from './store.js';
import * as api from './api.js';
import * as plans from './plans.js';
import * as blacklist from './blacklist.js';
import * as rules from './rules.js';
import { refreshGames, getClanGames } from './games.js';
import { requireRole, handleAuth, cleanupAuth, checkCsrf } from './auth.js';

/** Public data: browsers revalidate after a minute; the edge cache keeps it until the next collection. */
const PUBLIC_CACHE = 'public, max-age=60';
const EDGE_TTL = 3600;
/** Anything that depends on who is signed in. */
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

const MEMBER_ROLES = ['leader', 'coLeader', 'admin', 'member'];
const EDITOR_ROLES = ['leader', 'coLeader'];

const bodyText = (body) => body instanceof api.RawJson ? body.text : JSON.stringify(body);

const json = (body, status = 200, headers = { 'Cache-Control': 'no-store' }) => new Response(bodyText(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
});
const privateJson = (body, status = 200) => json(body, status, PRIVATE_HEADERS);

/**
 * Added to every /api response (static files get theirs from public/_headers).
 * JSON is never meant to be rendered or framed.
 */
const API_SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000'
};

function withSecurityHeaders(res) {
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) {
        // The Discord sign-in navigations send `no-referrer` (their URLs carry the OAuth code and state).
        if (k === 'Referrer-Policy' && out.headers.has(k)) continue;
        out.headers.set(k, v);
    }
    return out;
}

/** Errors whose message is meant for the user (validation, 401/403 from requireRole, 409, ...). */
const isClientError = (e) => Number.isInteger(e?.status) && e.status >= 400 && e.status < 600;

class BadRequest extends Error {
    constructor(message) { super(message); this.status = 400; }
}

/** decodeURIComponent for a path segment; a malformed escape is the client's mistake (400), not ours. */
function decodeParam(s) {
    try { return decodeURIComponent(s); }
    catch { throw new BadRequest('Malformed URL.'); }
}

/**
 * A roster date to serve: a real calendar date from 2012 (Clash of Clans' launch)
 * to today, else '' (the latest roster). Keeps junk dates out of D1 and the cache.
 */
function rosterDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const t = Date.parse(`${s}T00:00:00Z`);
    if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) return '';
    return s >= '2012-08-02' && t <= Date.now() ? s : '';
}

/**
 * Public, cookie-independent GET routes: path -> { key, load }. `key` lists
 * the only inputs the response depends on (the edge cache key).
 */
function publicRoute(path, url, db) {
    const q = (k) => url.searchParams.get(k) || '';
    switch (path) {
        case 'clan': return { key: '', load: () => api.getClan(db) };
        case 'members': { const d = rosterDate(q('date')); return { key: `date=${d}`, load: () => api.getMembers(db, d) }; }
        case 'members/dates': return { key: '', load: () => api.getMemberDates(db) };
        case 'wars': return { key: '', load: () => api.getWars(db) };
        case 'raids': return { key: '', load: () => api.getRaids(db) };
        case 'cwl': return { key: '', load: () => api.getCwl(db) };
        case 'history': return { key: '', load: () => api.getHistory(db) };
        case 'clan-games': return { key: '', load: () => getClanGames(db) };
        case 'activity': return { key: '', load: () => api.getActivity(db) };
        case 'donations': return { key: `from=${api.donationsSince(q('from'))}`, load: () => api.getDonations(db, q('from')) };
    }
    if (path.startsWith('players/')) {
        // Only well-formed tags reach D1 and the edge cache (random strings would each get an entry).
        const tag = blacklist.normalizeTag(decodeParam(path.slice('players/'.length)));
        if (!tag) throw new BadRequest('That isn\'t a valid player tag.');
        return { key: `tag=${encodeURIComponent(tag)}`, load: () => api.getPlayer(db, tag) };
    }
    return null;
}

/**
 * Serves a public route through the Workers cache (caches.default), keyed by
 * the route, its inputs and the data version (bumped at the end of every
 * collection), so repeat page loads don't touch D1 until new data lands. The
 * key never includes cookies: these responses are the same for everyone.
 */
async function cachedPublic(url, path, route, version, ctx) {
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const key = new Request(`${url.origin}/__edge/api/${path}?${route.key}&v=${encodeURIComponent(version)}`);
    if (cache) {
        const hit = await cache.match(key).catch(() => null);
        if (hit) {
            return new Response(hit.body, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': PUBLIC_CACHE, 'X-Edge-Cache': 'HIT' } });
        }
    }
    const text = bodyText(await route.load());
    if (cache) {
        const copy = new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${EDGE_TTL}` } });
        ctx.waitUntil(cache.put(key, copy).catch(e => console.error('cache put', e?.message)));
    }
    return new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': PUBLIC_CACHE, ...(cache ? { 'X-Edge-Cache': 'MISS' } : {}) } });
}

async function handleApi(req, env, url, ctx, meta) {
    const db = env.DB;
    const path = url.pathname.replace(/^\/api\/?/, '');

    // (Accounts, /api/auth/*, are routed in fetch() before this.)
    if (path === 'war-plans' || path.startsWith('war-plans/')) return handlePlans(req, env, path);
    if (path === 'blacklist' || path.startsWith('blacklist/')) return handleBlacklist(req, env, path);
    if (path === 'rules' || path.startsWith('rules/')) return handleRules(req, env, path);
    if (path === 'sync') return handleSync(req, env, ctx);
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, 405);

    if (path === 'status') return json(await api.getStatus(db));
    if (path === 'clan-badge') return clanBadge(db);
    const route = publicRoute(path, url, db);
    if (!route) return json({ error: 'not found' }, 404);
    let version = meta.data_version || meta.last_success || 'none';
    // Clan Games readings land between collections (see games.js).
    if (path === 'clan-games') version += `|${meta.games_version || ''}`;
    return cachedPublic(url, path, route, String(version), ctx);
}

const BADGE_ORIGIN = 'https://api-assets.clashofclans.com/';

/**
 * The clan's own badge, same-origin, so exports can draw it into PDFs and
 * workbooks (the asset CDN sends no CORS headers). Only ever this one image:
 * the URL comes from the stored clan profile, never from the request.
 */
async function clanBadge(db) {
    const row = await db.prepare('SELECT data FROM clan_daily ORDER BY date DESC LIMIT 1').first();
    const urls = row ? JSON.parse(row.data).badgeUrls || {} : {};
    const src = urls.medium || urls.large || urls.small;
    if (typeof src !== 'string' || !src.startsWith(BADGE_ORIGIN)) return json({ error: 'not found' }, 404);
    const res = await fetch(src, { cf: { cacheTtl: 86400, cacheEverything: true } });
    if (!res.ok || !(res.headers.get('Content-Type') || '').startsWith('image/png')) return json({ error: 'badge unavailable' }, 502);
    return new Response(res.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } });
}

/**
 * War plans are private to the clan: GET /api/war-plans[/:id] for signed-in
 * clan members; PUT /api/war-plans/:id (or /defaults) for signed-in Leaders
 * and Co-Leaders (plans of ended wars: the Leader only, checked in plans.js).
 * Never cached anywhere (private, no-store, Vary: Cookie).
 */
async function handlePlans(req, env, path) {
    const db = env.DB;
    const id = path === 'war-plans' ? null : decodeParam(path.slice('war-plans/'.length));
    if (req.method !== 'GET' && (req.method !== 'PUT' || !id)) return privateJson({ error: 'method not allowed' }, 405);
    try {
        if (req.method === 'GET') {
            // GET: requireRole checks the session only (CSRF applies to writes).
            await requireRole(req, env, MEMBER_ROLES);
            return privateJson(id ? await plans.getWarPlan(db, id) : await plans.getWarPlans(db));
        }
        const user = await requireRole(req, env, EDITOR_ROLES);
        return privateJson(id === 'defaults' ? await plans.putDefaults(db, req, user) : await plans.putWarPlan(db, id, req, user));
    } catch (e) {
        if (isClientError(e)) return privateJson({ error: e.message }, e.status);
        throw e;
    }
}

/**
 * Blacklist, private to Leaders and Co-Leaders: GET /api/blacklist (entries and
 * alerts), GET /api/blacklist/lookup/:tag (who a tag is, from the Clash API),
 * PUT / DELETE /api/blacklist/:tag, POST /api/blacklist/alerts/:id/handled.
 * Never cached anywhere (private, no-store, Vary: Cookie).
 */
async function handleBlacklist(req, env, path) {
    const db = env.DB;
    const rest = path === 'blacklist' ? '' : decodeParam(path.slice('blacklist/'.length));
    const alert = /^alerts\/([^/]+)\/handled$/.exec(rest);
    const lookup = /^lookup\/(.+)$/.exec(rest);
    const ok = (req.method === 'GET' && (!rest || lookup)) || (alert && req.method === 'POST')
        || (rest && !alert && !lookup && !rest.startsWith('alerts/') && (req.method === 'PUT' || req.method === 'DELETE'));
    if (!ok) return privateJson({ error: 'method not allowed' }, 405);
    try {
        const user = await requireRole(req, env, EDITOR_ROLES);
        if (lookup) return privateJson(await blacklist.lookupPlayer(env, lookup[1], user));
        if (req.method === 'GET') return privateJson(await blacklist.getBlacklist(db));
        if (alert) return privateJson(await blacklist.handleAlert(db, alert[1], user));
        if (req.method === 'DELETE') return privateJson(await blacklist.deleteEntry(db, rest, user));
        return privateJson(await blacklist.putEntry(env, rest, req, user));
    } catch (e) {
        if (isClientError(e)) return privateJson({ error: e.message }, e.status);
        throw e;
    }
}

/**
 * Clan rules: GET /api/rules for signed-in clan members (leaders also get the
 * webhook status and their decisions); PUT /api/rules, PUT /api/rules/webhook,
 * POST /api/rules/webhook/test and POST /api/rules/actions for Leaders and
 * Co-Leaders. Never cached anywhere (private, no-store, Vary: Cookie).
 */
async function handleRules(req, env, path) {
    const rest = path === 'rules' ? '' : path.slice('rules/'.length);
    const route = `${req.method} ${rest}`;
    const known = ['GET ', 'PUT ', 'PUT webhook', 'POST webhook/test', 'POST actions'];
    if (!known.includes(route)) return privateJson({ error: 'method not allowed' }, 405);
    try {
        if (route === 'GET ') return privateJson(await rules.getRules(env, await requireRole(req, env, MEMBER_ROLES)));
        const user = await requireRole(req, env, EDITOR_ROLES);
        if (route === 'PUT ') return privateJson(await rules.putRules(env, req, user));
        if (route === 'PUT webhook') return privateJson(await rules.putWebhook(env, req, user));
        if (route === 'POST webhook/test') return privateJson(await rules.testWebhook(env, req, user));
        return privateJson(await rules.putAction(env, req, user));
    } catch (e) {
        if (isClientError(e)) return privateJson({ error: e.message }, e.status);
        throw e;
    }
}

/**
 * POST /api/sync: the dashboard's sync button (the status pill). Starts a full collection
 * in the background, at most once every 15 minutes (api.MANUAL_SYNC_MS) for the
 * whole site, and not within 15 minutes of the last successful collection
 * (hourly or manual). The cooldown is the `manual_sync` lease, taken
 * atomically and never released after a run, so a burst of clicks from any
 * number of visitors starts one collection. Refusals are 429 with nextSyncAt.
 */
async function handleSync(req, env, ctx) {
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    checkCsrf(req);
    const db = env.DB;
    const now = Date.now();
    const tooSoon = (nextSyncAt) => {
        const secs = Math.max(1, Math.ceil((Date.parse(nextSyncAt) - now) / 1000));
        const mins = Math.ceil(secs / 60);
        return json({ error: `Synced recently. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, nextSyncAt },
            429, { 'Cache-Control': 'no-store', 'Retry-After': String(secs) });
    };

    const status = await api.getStatus(db);
    if (status.nextSyncAt && Date.parse(status.nextSyncAt) > now) return tooSoon(status.nextSyncAt);
    const lease = await tryLease(db, 'manual_sync', api.MANUAL_SYNC_MS, now);
    if (!lease) return tooSoon((await api.getStatus(db)).nextSyncAt || new Date(now + api.MANUAL_SYNC_MS).toISOString());

    // Marks a collection as running, so the dashboard polls until it finishes.
    const previous = await getMeta(db, 'last_collect');
    const startedAt = new Date(now).toISOString();
    await setMeta(db, 'last_collect', { startedAt, steps: {}, manual: true });
    ctx.waitUntil(collect(env, { manual: true }).then(async (r) => {
        if (!r.skipped) return;
        // Another run held the collection lease: nothing ran, so give the button back.
        await setMeta(db, 'last_collect', previous ?? { startedAt, finishedAt: new Date().toISOString(), steps: {} });
        await lease.release();
    }).catch(e => console.error('manual sync', e?.message)));
    return json({ startedAt, nextSyncAt: new Date(now + api.MANUAL_SYNC_MS).toISOString() }, 202);
}

/** The meta values every API request needs, in one query. */
async function readMeta(db) {
    const { results } = await db.prepare("SELECT key, value FROM meta WHERE key IN ('last_success', 'data_version', 'games_version')").all();
    return Object.fromEntries(results.map(r => [r.key, JSON.parse(r.value)]));
}

/**
 * Until the first successful collection (new deployment, or a token that was
 * just added), requests start a collection at most every 5 minutes so data
 * shows up without waiting for the top of the hour. The 5-minute lease is
 * taken atomically, so a burst of requests starts one collection, not many.
 * After that only the cron collects.
 */
async function bootstrap(env, ctx, meta) {
    if (meta.last_success) return;
    if (!(await tryLease(env.DB, 'bootstrap_lease', 5 * 60_000))) return;
    // Marks a collection as running, so the dashboard polls until it finishes.
    await setMeta(env.DB, 'last_collect', { startedAt: new Date().toISOString(), steps: {}, bootstrap: true });
    ctx.waitUntil(collect(env, { bootstrap: true }).catch(e => console.error('bootstrap collect', e?.message)));
}

export default {
    async fetch(req, env, ctx) {
        const url = new URL(req.url);
        // Accounts (each route applies the schema itself when it needs D1; starting a Discord sign-in
        // never does), so a flood of sign-in starts costs no D1 reads or writes at all.
        if (url.pathname.startsWith('/api/auth/')) return withSecurityHeaders(await handleAuth(req, env, url.pathname.slice('/api/auth/'.length)));
        if (url.pathname.startsWith('/api/')) {
            try {
                await ensureSchema(env.DB);
                const meta = await readMeta(env.DB);
                await bootstrap(env, ctx, meta);
                return withSecurityHeaders(await handleApi(req, env, url, ctx, meta));
            } catch (e) {
                if (isClientError(e)) return withSecurityHeaders(json({ error: e.message }, e.status));
                // Details go to the logs only; the client gets a generic message.
                console.error('api error', url.pathname, e?.name, e?.message, e?.stack);
                return withSecurityHeaders(json({ error: 'Something went wrong.' }, 500));
            }
        }
        return env.ASSETS.fetch(req);
    },

    // Fires every 5 minutes: the full collection (and auth cleanup) on the hour,
    // otherwise a war-only refresh when a war is near a deadline, plus a batch
    // of members' Clan Games achievement readings when any are due (games.js).
    async scheduled(event, env, ctx) {
        ctx.waitUntil(ensureSchema(env.DB).then(async () => {
            const at = new Date(event.scheduledTime);
            const onTheHour = at.getUTCMinutes() < 5;
            if (onTheHour) await cleanupAuth(env.DB).catch(e => console.error('auth cleanup', e?.message));
            const reminderSoon = await rules.remindersDue(env.DB, at.getTime()).catch(() => false);
            const r = onTheHour ? await collect(env)
                : (reminderSoon || await warDeadlineSoon(env.DB, at)) ? await collect(env, { warOnly: true }) : null;
            if (r) console.log('collect', r.skipped || JSON.stringify(r.steps));
            // Discord reminders for attacks left, after the war was refreshed.
            const sent = await rules.sendReminders(env, at.getTime()).catch(e => `error: ${e?.message}`);
            if (sent) console.log('reminders', sent);
            if (!onTheHour) {
                const g = await refreshGames(env, at).catch(e => `error: ${e?.message}`);
                if (g) console.log('clan games', g);
                // Blacklisted players are spotted within 5 minutes, not just at the hourly sync.
                const b = await blacklist.watchBlacklist(env, at.getTime()).catch(e => `error: ${e?.message}`);
                if (b) console.log('blacklist', b);
            }
        }).catch(e => console.error('scheduled', e?.message)));
    }
};
