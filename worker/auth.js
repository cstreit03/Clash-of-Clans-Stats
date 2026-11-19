/**
 * Clan accounts: "Sign in with Discord", a one-time link between a Discord
 * account and a player (proven with the in-game API token), sessions, and role
 * checks against the player's CURRENT in-game role. No passwords, no emails.
 *
 * Security model (see README "Accounts: security model"):
 * - Discord proves the Discord identity: OAuth2 authorization code flow with
 *   PKCE (S256), scope `identify` only. Starting a sign-in is stateless (no D1
 *   access): the random `state`, the PKCE verifier, the return route and the
 *   expiry (10 minutes) travel in the __Host-oauth cookie, sealed with AES-GCM
 *   under a key derived (HKDF) from DISCORD_CLIENT_SECRET, so the browser can
 *   neither read nor change them (SameSite=Lax: the callback is a top-level
 *   navigation from discord.com). The callback needs the URL `state` to equal
 *   the sealed one. Discord's codes are single use and bound to the PKCE
 *   challenge, so a replayed callback fails at Discord. The redirect URI comes
 *   from configuration (SITE_ORIGIN or DISCORD_REDIRECT_URI), never from the
 *   request. Discord's access token is used once to read the user id and dropped.
 * - A Discord account that isn't linked yet gets a link ticket, which is only a
 *   cookie: __Host-link (SameSite=Strict, 10 minutes) holds the Discord id and
 *   username, the return route, the expiry and a nonce, sealed the same way
 *   under its own key and associated data. Nothing about the account is written
 *   to D1 until a player is linked; see link() for why a replay can't link twice.
 * - The in-game API token proves the player, once, when a Discord account is
 *   linked: through the official /players/{tag}/verifytoken endpoint, reached
 *   through the RoyaleAPI proxy (COC_API_BASE). Only players on the latest
 *   roster snapshot can try, the player must be in the clan per a LIVE lookup,
 *   and upstream calls have a site-wide budget. The token is never stored.
 * - One player per Discord account and one Discord account per player. Linking
 *   a player that is linked elsewhere MOVES the link (the in-game token just
 *   proved ownership) and ends the old account's sessions.
 * - Sessions: 32 random bytes in an HttpOnly, Secure, SameSite=Lax __Host-
 *   cookie (Lax so the Discord callback sees, and replaces or ends, the session
 *   this browser already has); only the SHA-256 of the token is stored. Each session
 *   belongs to one link (link_id, random per link): unlinking, re-linking or a
 *   moved link ends every session of the old link. At most MAX_SESSIONS per link.
 * - A session never carries a role. Every check resolves the current role from
 *   the live player endpoint (cached for ROLE_TTL). If the lookup fails,
 *   Leader / Co-Leader access fails closed (503); only non-privileged roles
 *   may come from a recent roster snapshot.
 * - State-changing requests need Origin == request origin and X-Requested-With: fetch
 *   (so the Lax session cookie on cross-site top-level GETs can't change anything).
 *   The two GET navigations (start, callback) change nothing an attacker can use:
 *   start writes nothing and refuses requests that browsers mark as cross-site or
 *   as not a page navigation (Sec-Fetch-Site / Sec-Fetch-Dest), so another site
 *   can't start sign-ins in your browser; the callback needs the state sealed in
 *   the browser's own cookie, and Discord's code only works with the PKCE
 *   verifier, which only the Worker can unseal.
 * - Rate limits are counters per (scope, key, 15-minute window), reserved with
 *   a single atomic UPSERT BEFORE the work they protect. Keys are HMAC-SHA256
 *   (key derived from a server secret) of the IP bucket or Discord account, so
 *   the table can't be reversed to IP addresses.
 */
import { CocApi, encodeTag } from './coc.js';
import { ensureSchema } from './schema.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const SESSION_COOKIE = '__Host-session';
export const OAUTH_COOKIE = '__Host-oauth';
export const LINK_COOKIE = '__Host-link';
const SESSION_IDLE = 30 * DAY;          // sliding expiry
const SESSION_MAX = 90 * DAY;           // absolute lifetime
const SESSION_TOUCH = 60 * MINUTE;      // how often last_seen / expiry are refreshed
const MAX_SESSIONS = 10;                // per link; older ones are dropped
const STATE_TTL = 10 * MINUTE;          // a sign-in started at Discord must come back within this
const LINK_TTL = 10 * MINUTE;           // after Discord: time to link a player
const ROLE_TTL = 5 * MINUTE;            // a successful live lookup is trusted this long
const ROLE_FAIL_TTL = MINUTE;           // a failed lookup isn't retried upstream for this long
const SNAPSHOT_MAX_AGE = 2 * DAY;       // roster fallback (non-privileged roles only) when this fresh

export const MAX_BODY = 4096;

/** Discord endpoints (identify scope only). */
export const DISCORD_AUTHORIZE = 'https://discord.com/oauth2/authorize';
export const DISCORD_TOKEN = 'https://discord.com/api/oauth2/token';
export const DISCORD_ME = 'https://discord.com/api/users/@me';
export const CALLBACK_PATH = '/api/auth/discord/callback';
export const DISCORD_TIMEOUT_MS = 8000;

/**
 * Rate limits: attempts per fixed 15-minute window. Each is a counter row
 * reserved before the work it protects (see reserve()).
 */
const WINDOW = 15 * MINUTE;
const LIMITS = {
    'verify-ip': 10,        // player checks per IP bucket (each one calls Clash of Clans)
    'verify-discord': 5,    // player checks per Discord account (one account can't use up the site-wide budget)
    'verify-global': 60,    // player checks site-wide: protects the CoC API key
    'signin-ip': 20,        // finished Discord sign-ins (code exchanges) per IP bucket
    'signin-discord': 10,   // finished Discord sign-ins per Discord account
    'lookup-user': 20,      // blacklist tag lookups per signed-in Leader / Co-Leader
    'lookup-global': 60     // blacklist tag lookups site-wide: protects the CoC API key
};
/** After this many player checks per Discord account and window, a failed one also clears the link cookie. */
const MAX_LINK_FAILS = LIMITS['verify-discord'];
/** Discord answers with one of these (instead of showing its consent screen) when prompt=none can't be honoured. */
const PROMPT_ERRORS = new Set(['consent_required', 'interaction_required', 'login_required']);

export const ROLES = ['leader', 'coLeader', 'admin', 'member'];
/** Roles that are never granted from stale data. */
const PRIVILEGED = new Set(['leader', 'coLeader']);
const TAG_RE = /^#[0289PYLQGRJCUV]{3,14}$/;
const API_TOKEN_RE = /^[A-Za-z0-9]{4,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;            // our random tokens (32 bytes, base64url)
const SEALED_RE = /^[A-Za-z0-9_-]{40,1024}$/;       // the sealed __Host-oauth and __Host-link cookies
const SNOWFLAKE_RE = /^\d{17,20}$/;
const CODE_RE = /^[A-Za-z0-9._~-]{1,256}$/;
/** Where to go after signing in: a hash route of this site, nothing else. */
const RETURN_RE = /^#\/[A-Za-z0-9\-._~/%]{0,200}$/;
const DEFAULT_RETURN = '#/account';

/** Error carrying an HTTP status and a message that is safe to show. */
export class HttpError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        Object.assign(this, extra);
    }
}

const roleUnavailable = () => new HttpError(503, 'Can\'t confirm your role with Clash of Clans right now. Try again in a minute.', { retryAfter: 60 });

// ---------- Encoding + crypto helpers ----------

const enc = new TextEncoder();

export function b64url(bytes) {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function sha256Hex(text) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
    return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}

/** PKCE S256: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier) {
    return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(verifier))));
}

function b64urlDecode(s) {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
}

/**
 * Keys derived (HKDF-SHA256) from a server secret, one per fixed purpose label,
 * so no extra secret has to be configured. Cached per isolate.
 */
const OAUTH_KEY_INFO = 'coc-stats/oauth-cookie/aes-gcm/v1';
const LINK_KEY_INFO = 'coc-stats/link-cookie/aes-gcm/v1';
const LIMIT_KEY_INFO = 'coc-stats/rate-limit-keys/hmac/v1';
/** Labels of the AES-GCM keys (sealed cookies); every other label is an HMAC key. */
const SEAL_KEY_INFOS = new Set([OAUTH_KEY_INFO, LINK_KEY_INFO]);
const derivedKeys = new Map();
function deriveKey(secret, info) {
    const id = `${info}\n${secret}`;
    let key = derivedKeys.get(id);
    if (!key) {
        if (derivedKeys.size > 8) derivedKeys.clear();
        key = (async () => {
            const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey']);
            const params = { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('coc-stats'), info: enc.encode(info) };
            return SEAL_KEY_INFOS.has(info)
                ? crypto.subtle.deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
                : crypto.subtle.deriveKey(params, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
        })();
        key.catch(() => derivedKeys.delete(id));
        derivedKeys.set(id, key);
    }
    return key;
}

/** Constant-time comparison of two byte arrays (length is not secret here). */
export function timingSafeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
}

// ---------- Configuration ----------

/**
 * The Discord sign-in settings, or null when sign-in isn't set up:
 * DISCORD_CLIENT_ID (a snowflake; the placeholder in wrangler.toml doesn't
 * count), DISCORD_CLIENT_SECRET (a Worker secret), and the redirect URI from
 * DISCORD_REDIRECT_URI or SITE_ORIGIN + CALLBACK_PATH. The redirect URI must be
 * https (http only for localhost) and point at CALLBACK_PATH.
 */
export function discordConfig(env) {
    const clientId = typeof env?.DISCORD_CLIENT_ID === 'string' ? env.DISCORD_CLIENT_ID.trim() : '';
    const secret = typeof env?.DISCORD_CLIENT_SECRET === 'string' ? env.DISCORD_CLIENT_SECRET.trim() : '';
    if (!SNOWFLAKE_RE.test(clientId) || secret.length < 8) return null;
    const site = typeof env.SITE_ORIGIN === 'string' ? env.SITE_ORIGIN.trim().replace(/\/+$/, '') : '';
    const raw = typeof env.DISCORD_REDIRECT_URI === 'string' && env.DISCORD_REDIRECT_URI.trim()
        ? env.DISCORD_REDIRECT_URI.trim() : site ? `${site}${CALLBACK_PATH}` : '';
    let u;
    try { u = new URL(raw); } catch { return null; }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) return null;
    if (u.pathname !== CALLBACK_PATH || u.search || u.hash || u.username || u.password) return null;
    return { clientId, secret, redirectUri: u.href, origin: u.origin };
}

// ---------- Input validation ----------

/** "#abc 123", "abc123" -> "#ABC123"; null if it isn't a valid player tag. */
export function normalizeTag(input) {
    if (typeof input !== 'string' || input.length > 32) return null;
    const t = '#' + input.trim().toUpperCase().replace(/^#/, '').replace(/\s+/g, '').replace(/O/g, '0');
    return TAG_RE.test(t) ? t : null;
}

/** A same-site hash route ("#/wars/x") to return to after signing in; anything else -> "#/account". */
export function safeReturn(input) {
    return typeof input === 'string' && RETURN_RE.test(input) ? input : DEFAULT_RETURN;
}

// ---------- Request helpers ----------

export const clientIp = (req) => req.headers.get('CF-Connecting-IP') || 'unknown';

/**
 * The rate-limit bucket for an IP: IPv4 addresses as-is (/32), IPv6 by /64
 * (one subscriber usually gets a whole /64, so per-address limits would be free
 * to dodge). IPv4-mapped IPv6 counts as the IPv4 address.
 */
export function ipBucket(ip) {
    if (typeof ip !== 'string' || !ip) return 'unknown';
    ip = ip.trim().toLowerCase();
    const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return mapped[1];
    if (!ip.includes(':')) return ip;
    let addr = ip.split('%')[0];
    // An embedded IPv4 tail only affects the last 32 bits, never the /64.
    if (/\d+\.\d+\.\d+\.\d+$/.test(addr)) addr = addr.replace(/\d+\.\d+\.\d+\.\d+$/, '0:0');
    const [head, tail] = addr.split('::');
    const h = head ? head.split(':') : [];
    const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
    const groups = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
    if (groups.length !== 8 || !groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return ip;
    return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function parseCookies(header) {
    const out = {};
    for (const part of (header || '').split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        const k = part.slice(0, i).trim();
        if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
    }
    return out;
}

/** One of our random-token cookies, if present and well-formed. */
function cookieValue(req, name) {
    const v = parseCookies(req.headers.get('Cookie'))[name];
    return v && TOKEN_RE.test(v) ? v : null;
}

const isSafeMethod = (m) => m === 'GET' || m === 'HEAD';

/**
 * CSRF defence for state-changing requests: the browser-set Origin must be this
 * site, and the custom header (which a cross-site form can't send) must be present.
 */
export function checkCsrf(req) {
    if (isSafeMethod(req.method)) return;
    const origin = req.headers.get('Origin');
    if (!origin || origin !== new URL(req.url).origin) throw new HttpError(403, 'Request blocked (cross-site).');
    if (req.headers.get('X-Requested-With') !== 'fetch') throw new HttpError(403, 'Request blocked (missing header).');
}

/** Reads a JSON object body of at most MAX_BODY bytes. */
export async function readJson(req) {
    const type = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw new HttpError(415, 'Send JSON.');
    const declared = Number(req.headers.get('Content-Length'));
    if (declared > MAX_BODY) throw new HttpError(413, 'Request too large.');
    let size = 0;
    const chunks = [];
    if (req.body) {
        const reader = req.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_BODY) { await reader.cancel().catch(() => {}); throw new HttpError(413, 'Request too large.'); }
            chunks.push(value);
        }
    }
    const bytes = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
    let data;
    try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new HttpError(400, 'Invalid JSON.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Invalid JSON.');
    return data;
}

// ---------- Rate limiting ----------

/**
 * Counter keys: HMAC-SHA256 under a key derived from a server secret
 * (DISCORD_CLIENT_SECRET, else COC_API_TOKEN), so the table holds no raw IPs or
 * Discord ids and can't be reversed by hashing every possible IP. Without
 * either secret the auth endpoints refuse (503).
 */
async function limitKey(env, kind, value) {
    const secret = [env?.DISCORD_CLIENT_SECRET, env?.COC_API_TOKEN].map(s => typeof s === 'string' ? s.trim() : '').find(s => s.length >= 8);
    if (!secret) throw new HttpError(503, 'Signing in isn\'t available right now.');
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await deriveKey(secret, LIMIT_KEY_INFO), enc.encode(`${kind}:${value}`)));
    return Array.from(mac, b => b.toString(16).padStart(2, '0')).join('');
}
const windowOf = (now) => Math.floor(now / WINDOW);
const retryAfterSec = (now) => Math.max(1, Math.ceil(((windowOf(now) + 1) * WINDOW - now) / 1000));

function tooMany(now, message = 'Too many attempts.') {
    const retryAfter = retryAfterSec(now);
    const mins = Math.ceil(retryAfter / 60);
    return new HttpError(429, `${message} Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { retryAfter });
}

const busy = (now) => new HttpError(503, 'Too many requests right now. Try again shortly.', { retryAfter: retryAfterSec(now) });

/**
 * Atomically reserves one attempt in counter (scope, key) for the current
 * window: true when it was under `limit`, false when it is used up. A single
 * conditional UPSERT, so concurrent requests can never overshoot the limit,
 * and a refused attempt writes nothing.
 */
async function reserve(db, scope, key, now, { sub = '', limit = LIMITS[scope] } = {}) {
    const r = await db.prepare(`INSERT INTO auth_limits (scope, key, sub, win, n) VALUES (?1, ?2, ?3, ?4, 1)
        ON CONFLICT (scope, key, win, sub) DO UPDATE SET n = n + 1 WHERE n < ?5`)
        .bind(scope, key, sub, windowOf(now), limit).run();
    return (r?.meta?.changes ?? 0) > 0;
}

/**
 * Reserves one Clash API call for a signed-in feature (e.g. blacklist lookups):
 * one per `user` and one site-wide, per 15-minute window. Throws 429 with the
 * wait when either is used up.
 */
export async function reserveApiCall(env, kind, user, now = Date.now()) {
    const db = env.DB;
    const scopeUser = `${kind}-user`, scopeAll = `${kind}-global`;
    if (!LIMITS[scopeUser] || !LIMITS[scopeAll]) throw new Error(`unknown limit ${kind}`);
    if (!(await reserve(db, scopeUser, await limitKey(env, scopeUser, user.tag), now))) {
        throw tooMany(now, `That's a lot of lookups (${LIMITS[scopeUser]} per 15 minutes).`);
    }
    if (!(await reserve(db, scopeAll, await limitKey(env, scopeAll, 'all'), now))) {
        throw tooMany(now, 'Lookups are busy across the site right now.');
    }
}

/** Current count of a counter (a read only). */
async function peek(db, scope, key, now, sub = '') {
    const row = await db.prepare('SELECT n FROM auth_limits WHERE scope = ? AND key = ? AND sub = ? AND win = ?')
        .bind(scope, key, sub, windowOf(now)).first();
    return row?.n ?? 0;
}

// ---------- Current role ----------

/** Latest roster snapshot row for `tag`, only if the snapshot is recent. */
async function rosterRole(db, tag, now) {
    const snap = await db.prepare(`SELECT name, role, date FROM member_daily
        WHERE tag = ? AND date = (SELECT MAX(date) FROM member_daily)`).bind(tag).first();
    if (!snap || now - Date.parse(`${snap.date}T00:00:00Z`) > SNAPSHOT_MAX_AGE) return null;
    return snap;
}

/**
 * The player's current clan role: { name, role, source } where role is null when
 * the player isn't in the clan (or can't be confirmed). Live from the CoC API,
 * cached for ROLE_TTL. When the lookup fails (cached for ROLE_FAIL_TTL so an
 * outage doesn't mean one upstream call per request) the result has
 * `unconfirmed: true`, and its role comes from a recent roster snapshot only
 * if that role is NOT privileged: Leader / Co-Leader are never granted from
 * stale data. `fresh` skips the positive cache (but not the failure cache).
 *
 * Rows are only kept for linked players: a successful lookup is cached when the
 * tag is linked or `linking` (the tag being linked right now); a failed lookup
 * is remembered only for linked tags (linking attempts have their own limits).
 */
export async function currentRole(env, tag, { now = Date.now(), fresh = false, linking = false } = {}) {
    const db = env.DB;
    const cached = await db.prepare('SELECT name, role, in_clan, checked FROM role_cache WHERE tag = ?').bind(tag).first();
    const age = cached && cached.checked <= now ? now - cached.checked : Infinity;
    let failed = false;
    if (cached?.in_clan === -1 && age < ROLE_FAIL_TTL) {
        failed = true;
    } else if (!fresh && cached && cached.in_clan !== -1 && age < ROLE_TTL) {
        return { name: cached.name, role: cached.in_clan ? cached.role : null, source: 'cache' };
    } else {
        try {
            const player = await new CocApi(env).get(`/players/${encodeTag(tag)}`);
            const inClan = !!player && player.clan?.tag === env.CLAN_TAG && ROLES.includes(player.role);
            const result = { name: player?.name ?? null, role: inClan ? player.role : null };
            await db.prepare(`INSERT OR REPLACE INTO role_cache (tag, name, role, in_clan, checked)
                SELECT ?1, ?2, ?3, ?4, ?5 WHERE ?6 = 1 OR EXISTS (SELECT 1 FROM discord_links WHERE tag = ?1)`)
                .bind(tag, result.name, result.role, inClan ? 1 : 0, now, linking ? 1 : 0).run();
            return { ...result, source: 'live' };
        } catch (e) {
            failed = true;
            console.error('role check: CoC API unavailable', e.message);
            // Remember the failure for a linked player (keeping a still-valid positive entry untouched).
            await db.prepare(`INSERT INTO role_cache (tag, name, role, in_clan, checked)
                SELECT ?1, NULL, NULL, -1, ?2 WHERE EXISTS (SELECT 1 FROM discord_links WHERE tag = ?1)
                ON CONFLICT (tag) DO UPDATE SET in_clan = -1, role = NULL, checked = excluded.checked
                WHERE role_cache.in_clan = -1 OR role_cache.checked <= ?3 OR role_cache.checked > ?2`)
                .bind(tag, now, now - ROLE_TTL).run().catch(err => console.error('role cache', err.message));
        }
    }
    if (failed) {
        const snap = await rosterRole(db, tag, now);
        const role = snap && ROLES.includes(snap.role) && !PRIVILEGED.has(snap.role) ? snap.role : null;
        return { name: snap?.name ?? cached?.name ?? null, role, source: 'roster', unconfirmed: true };
    }
}

// ---------- Cookies ----------

const cookie = (name, value, maxAgeSec, sameSite = 'Strict') =>
    `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${maxAgeSec}`;
// Lax (both): the browser must send them on the top-level navigation back from discord.com.
// Writes stay protected by the Origin + X-Requested-With checks, not by SameSite.
const sessionCookie = (token) => cookie(SESSION_COOKIE, token, Math.floor(SESSION_MAX / 1000), 'Lax');
export const clearSessionCookie = () => cookie(SESSION_COOKIE, '', 0, 'Lax');
const oauthCookie = (sealed) => cookie(OAUTH_COOKIE, sealed, STATE_TTL / 1000, 'Lax');
const clearOauthCookie = () => cookie(OAUTH_COOKIE, '', 0, 'Lax');
const linkCookie = (token) => cookie(LINK_COOKIE, token, LINK_TTL / 1000);
const clearLinkCookie = () => cookie(LINK_COOKIE, '', 0);

// ---------- Sessions ----------

/**
 * Issues a fresh session for the link `linkId` (never reuses one the browser
 * sent, so a planted cookie can't be "upgraded") and deletes the session it
 * replaces. Only created while the link still exists (returns null otherwise).
 * Keeps at most MAX_SESSIONS per link (newest first).
 */
async function createSession(req, db, linkId, now) {
    const old = cookieValue(req, SESSION_COOKIE);
    const token = randomToken(32);
    const stmts = [];
    if (old) stmts.push(db.prepare('DELETE FROM auth_sessions WHERE id_hash = ?').bind(await sha256Hex(old)));
    stmts.push(db.prepare(`INSERT INTO auth_sessions (id_hash, link_id, created, expires, last_seen)
        SELECT ?, link_id, ?, ?, ? FROM discord_links WHERE link_id = ?`)
        .bind(await sha256Hex(token), now, now + SESSION_IDLE, now, linkId));
    stmts.push(db.prepare(`DELETE FROM auth_sessions WHERE link_id = ? AND id_hash NOT IN (
        SELECT id_hash FROM auth_sessions WHERE link_id = ? ORDER BY created DESC, last_seen DESC LIMIT ${MAX_SESSIONS})`).bind(linkId, linkId));
    const results = await db.batch(stmts);
    if ((results[old ? 1 : 0]?.meta?.changes ?? 0) !== 1) return null;
    return sessionCookie(token);
}

/** The signed-in user's session joined with its link ({ id_hash, link_id, tag, name, discord_name, ... }) or null. */
async function sessionRow(req, env, now) {
    const token = cookieValue(req, SESSION_COOKIE);
    if (!token) return null;
    const db = env.DB;
    const id = await sha256Hex(token);
    // The link must still exist: unlinking or moving the player ends the session.
    const row = await db.prepare(`SELECT s.id_hash, s.link_id, s.created, s.expires, s.last_seen, l.tag, l.name, l.discord_name, l.created AS linked_at
        FROM auth_sessions s JOIN discord_links l ON l.link_id = s.link_id WHERE s.id_hash = ?`).bind(id).first();
    if (!row) return null;
    if (row.expires <= now) {
        await db.prepare('DELETE FROM auth_sessions WHERE id_hash = ?').bind(id).run();
        return null;
    }
    if (now - row.last_seen > SESSION_TOUCH) {
        const expires = Math.min(now + SESSION_IDLE, row.created + SESSION_MAX);
        await db.prepare('UPDATE auth_sessions SET last_seen = ?, expires = ? WHERE id_hash = ?').bind(now, expires, id).run();
    }
    return row;
}

/**
 * { tag, name, role, linkedAt } plus `roleUnconfirmed: true` when the live lookup failed.
 * linkedAt (ms) is when this Discord account was linked to the player: new links wait
 * before they can change anything, and only plan wars that start after it (plans.js).
 */
const publicUser = (tag, name, cur, linkedAt) => ({ tag, name, role: cur.role, linkedAt, ...(cur.unconfirmed ? { roleUnconfirmed: true } : {}) });

/** { user, row } for the signed-in request, or null. */
async function signedIn(req, env, now) {
    const row = await sessionRow(req, env, now);
    if (!row) return null;
    const cur = await currentRole(env, row.tag, { now });
    if (cur.source !== 'roster' && cur.name && cur.name !== row.name) {
        await env.DB.prepare('UPDATE discord_links SET name = ? WHERE tag = ?').bind(cur.name, row.tag).run();
    }
    return { user: publicUser(row.tag, cur.name || row.name, cur, row.linked_at), row };
}

/**
 * { tag, name, role, linkedAt } for the signed-in user, or null. `role` is the CURRENT
 * clan role (null if the player is no longer in the clan). When Clash of Clans
 * can't be reached, `roleUnconfirmed` is true and `role` is at most a
 * non-privileged role from a recent roster snapshot (never Leader/Co-Leader).
 * Use requireRole() for authorisation.
 */
export async function getSession(req, env) {
    await ensureSchema(env.DB);
    return (await signedIn(req, env, Date.now()))?.user ?? null;
}

/**
 * Resolves { tag, name, role } when the request is signed in and the user's
 * current role is in `roles`; otherwise throws an Error with .status 401/403,
 * or 503 when the role can't be confirmed with Clash of Clans right now (never
 * granting Leader / Co-Leader from stale data). Non-GET requests must also
 * pass the CSRF check.
 */
export async function requireRole(req, env, roles) {
    checkCsrf(req);
    const session = await getSession(req, env);
    if (!session) throw new HttpError(401, 'Sign in first.');
    if (session.role && roles.includes(session.role)) return session;
    if (session.roleUnconfirmed) throw roleUnavailable();
    throw new HttpError(403, 'Your clan role doesn\'t allow this.');
}

// ---------- Discord ----------

class DiscordError extends Error {
    constructor(message, timeout = false) { super(message); this.name = 'DiscordError'; this.timeout = timeout; }
}

const isAbort = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError';

/** fetch() + read within DISCORD_TIMEOUT_MS. Errors never include tokens, codes or the secret. */
async function discordFetch(url, init, what, read) {
    try {
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS) });
        return await read(res);
    } catch (e) {
        if (e instanceof DiscordError) throw e;
        if (isAbort(e)) throw new DiscordError(`Discord ${what} timed out`, true);
        throw new DiscordError(`Discord ${what} failed (${e?.name || 'error'})`);
    }
}

/**
 * Exchanges the authorization code (with the PKCE verifier) and reads the
 * Discord user: { id, username }. The access token is only held in this
 * function and never stored or logged.
 */
async function discordIdentity(cfg, code, verifier) {
    const body = new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.secret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: cfg.redirectUri,
        code_verifier: verifier
    });
    const accessToken = await discordFetch(DISCORD_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body
    }, 'token exchange', async (res) => {
        const data = await res.json().catch(e => { if (isAbort(e)) throw e; return null; });
        // Only Discord's short error code is kept (e.g. invalid_grant), never the body.
        const reason = typeof data?.error === 'string' ? data.error.replace(/[^a-z_]/gi, '').slice(0, 40) : '';
        if (!res.ok) throw new DiscordError(`Discord token exchange ${res.status}${reason ? ` (${reason})` : ''}`);
        if (typeof data?.access_token !== 'string' || !data.access_token) throw new DiscordError('Discord token exchange: no access token');
        return data.access_token;
    });
    return discordFetch(DISCORD_ME, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
    }, 'user lookup', async (res) => {
        if (!res.ok) throw new DiscordError(`Discord user lookup ${res.status}`);
        const me = await res.json().catch(e => { if (isAbort(e)) throw e; return null; });
        if (typeof me?.id !== 'string' || !SNOWFLAKE_RE.test(me.id)) throw new DiscordError('Discord user lookup: no user id');
        const username = typeof me.username === 'string' ? me.username.slice(0, 40) : '';
        return { id: me.id, username };
    });
}

/** Fixed outcome codes the account page knows how to explain. Nothing from the request is ever echoed. */
const OUTCOMES = new Set(['denied', 'state', 'discord', 'config', 'busy', 'failed']);

/**
 * A minimal page for a sign-in navigation that went wrong: the real status code,
 * plus an immediate refresh to the account page, which explains `code`.
 * Static text only, no scripts or styles (the API's CSP allows neither).
 */
function outcomePage(status, code, cookies = []) {
    if (!OUTCOMES.has(code)) code = 'failed';
    const target = `/#/account/error/${code}`;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${target}"><title>Sign-in</title></head>
<body><p>Signing in didn't work. <a href="${target}">Back to the site</a></p></body></html>`;
    const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    for (const c of cookies) headers.append('Set-Cookie', c);
    return new Response(html, { status, headers });
}

/** 302 to a path of this site, or to the configured origin (never to anything from the request). */
function redirect(location, cookies = []) {
    const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    for (const c of cookies) headers.append('Set-Cookie', c);
    return new Response(null, { status: 302, headers });
}

/**
 * Sealed cookies: JSON encrypted with AES-256-GCM (random 96-bit IV) under a
 * key derived (HKDF) from DISCORD_CLIENT_SECRET, a separate key (HKDF label)
 * per cookie and the cookie name as associated data, so the browser can neither
 * read nor change the contents and one sealed cookie can't be passed off as the
 * other. Resetting the client secret makes every sealed cookie unreadable:
 * sign-ins and links in progress simply have to start again.
 */
const SEALED_KEYS = { [OAUTH_COOKIE]: OAUTH_KEY_INFO, [LINK_COOKIE]: LINK_KEY_INFO };

async function seal(cfg, name, payload) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(cfg.secret, SEALED_KEYS[name]);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(name) }, key, enc.encode(JSON.stringify(payload))));
    const out = new Uint8Array(iv.length + ct.length);
    out.set(iv);
    out.set(ct, iv.length);
    return b64url(out);
}

/** The payload of this browser's sealed cookie `name` (an object), or null if it is missing or doesn't unseal. */
async function unseal(cfg, req, name) {
    const raw = parseCookies(req.headers.get('Cookie'))[name];
    if (!raw || !SEALED_RE.test(raw)) return null;
    try {
        const bytes = b64urlDecode(raw);
        if (bytes.length < 12 + 16 + 2) return null;
        const key = await deriveKey(cfg.secret, SEALED_KEYS[name]);
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: enc.encode(name) }, key, bytes.subarray(12));
        const p = JSON.parse(new TextDecoder().decode(pt));
        return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
    } catch { return null; }
}

/**
 * The pending sign-in, sealed into the __Host-oauth cookie. Fields: s = state,
 * v = PKCE verifier, r = return route, e = expiry (epoch ms), p = the prompt
 * Discord was asked for.
 */
const sealPending = (cfg, pending) => seal(cfg, OAUTH_COOKIE, pending);

/** This browser's pending sign-in, if its cookie unseals, is well-formed and unexpired; else null. */
async function openPending(cfg, req, now) {
    const p = await unseal(cfg, req, OAUTH_COOKIE);
    if (!p || !TOKEN_RE.test(p.s) || !TOKEN_RE.test(p.v)) return null;
    if (!Number.isFinite(p.e) || p.e <= now || p.e > now + STATE_TTL) return null;
    return { state: p.s, verifier: p.v, returnTo: safeReturn(p.r), prompt: p.p === 'none' ? 'none' : '' };
}

/** A new pending sign-in: 302 to Discord's authorize page, with the sealed cookie. */
async function toDiscord(cfg, returnTo, now, prompt) {
    const state = randomToken(32);
    const verifier = randomToken(32);
    const sealed = await sealPending(cfg, { s: state, v: verifier, r: returnTo, e: now + STATE_TTL, p: prompt });
    const authorize = new URL(DISCORD_AUTHORIZE);
    authorize.search = new URLSearchParams({
        response_type: 'code',
        client_id: cfg.clientId,
        scope: 'identify',
        redirect_uri: cfg.redirectUri,
        state,
        code_challenge: await pkceChallenge(verifier),
        code_challenge_method: 'S256',
        // 'none' skips Discord's consent screen for someone who already authorised the app.
        ...(prompt ? { prompt } : {})
    }).toString();
    return redirect(authorize.href, [oauthCookie(sealed)]);
}

/**
 * Only a page navigation the user made on this site (or typed / bookmarked) may
 * start a sign-in. Browsers that send Fetch Metadata say so; without it (older
 * browsers) the request is allowed.
 */
function startRefused(req) {
    const site = req.headers.get('Sec-Fetch-Site');
    const dest = req.headers.get('Sec-Fetch-Dest');
    return (site !== null && site !== 'same-origin' && site !== 'none') || (dest !== null && dest !== 'document');
}

/**
 * GET /api/auth/discord/start?return=#/route -> 302 to Discord's authorize page.
 * Stateless: nothing is stored anywhere but the sealed __Host-oauth cookie
 * (10 minutes), so there is no table of pending sign-ins to fill up and a start
 * costs no D1 access. Refused for requests a browser marks as cross-site or as
 * not a page navigation (an <img>, an iframe, a fetch, a link on another site):
 * a page navigation goes to the account page instead, where the user can start
 * signing in themselves; anything else gets an empty 403.
 */
async function discordStart(req, env, now) {
    const cfg = discordConfig(env);
    if (!cfg) return outcomePage(503, 'config');
    if (startRefused(req)) {
        const dest = req.headers.get('Sec-Fetch-Dest');
        return dest === null || dest === 'document'
            ? redirect(`${cfg.origin}/#/account`)
            : new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    const url = new URL(req.url);
    const returnTo = safeReturn(url.searchParams.get('return'));
    // The cookie has to be on the origin Discord sends the user back to.
    if (url.origin !== cfg.origin) return redirect(`${cfg.origin}/api/auth/discord/start?return=${encodeURIComponent(returnTo)}`);
    return toDiscord(cfg, returnTo, now, 'none');
}

/**
 * GET /api/auth/discord/callback?code&state (or ?error&state) from Discord.
 * The browser's sealed cookie must open and be unexpired, and the URL state
 * must equal the state sealed in it (constant time). Only then is the cookie
 * cleared (so a request carrying someone else's state can't cancel your
 * sign-in), the sign-in counters reserved, and the code exchanged with the
 * sealed PKCE verifier. A linked Discord account gets a session (replacing the
 * one this browser sent) and goes back to where it started; an unlinked one
 * gets a sealed link-ticket cookie (10 min, no D1 row) and goes to the account
 * page to link a player.
 * If Discord couldn't skip its consent screen (prompt=none), the sign-in
 * restarts once, showing the consent screen.
 */
async function discordCallback(req, env, now) {
    const clear = clearOauthCookie();
    const cfg = discordConfig(env);
    if (!cfg) return outcomePage(503, 'config', [clear]);
    const db = env.DB;
    const q = new URL(req.url).searchParams;
    const state = q.get('state') || '';
    const pending = await openPending(cfg, req, now);
    // No usable pending sign-in in this browser (missing, forged, expired): clearing it costs nothing.
    if (!pending) return outcomePage(400, 'state', [clear]);
    // There is a pending sign-in, but this isn't its answer: leave it alone.
    if (!TOKEN_RE.test(state) || !timingSafeEqual(enc.encode(state), enc.encode(pending.state))) return outcomePage(400, 'state');

    const error = q.get('error');
    if (error) {
        if (error === 'access_denied') return redirect('/#/account/error/denied', [clear]);
        // prompt=none on a first sign-in: ask again, this time with Discord's consent screen (only once).
        if (pending.prompt === 'none' && PROMPT_ERRORS.has(error)) return toDiscord(cfg, pending.returnTo, now, '');
        return outcomePage(502, 'discord', [clear]);
    }
    const code = q.get('code') || '';
    if (!CODE_RE.test(code)) return outcomePage(400, 'discord', [clear]);

    // Before calling Discord: finished sign-ins per IP bucket (protects Discord's token endpoint and D1).
    if (!(await reserve(db, 'signin-ip', await limitKey(env, 'ip', ipBucket(clientIp(req))), now))) return outcomePage(429, 'busy', [clear]);

    let who;
    try {
        who = await discordIdentity(cfg, code, pending.verifier);
    } catch (e) {
        console.error('discord sign-in failed', e instanceof DiscordError ? e.message : e?.name);
        return outcomePage(e?.timeout ? 504 : 502, 'discord', [clear]);
    }
    // ... and per Discord account (each one writes a session or seals a link cookie).
    if (!(await reserve(db, 'signin-discord', await limitKey(env, 'discord', who.id), now))) return outcomePage(429, 'busy', [clear]);
    const returnTo = pending.returnTo;

    const link = await db.prepare('SELECT link_id, discord_name FROM discord_links WHERE discord_id = ?').bind(who.id).first();
    if (link) {
        if (link.discord_name !== who.username) {
            await db.prepare('UPDATE discord_links SET discord_name = ?, updated = ? WHERE link_id = ?').bind(who.username, now, link.link_id).run();
        }
        // Deletes the session this browser sent (whoever it belonged to) and issues a new one.
        const session = await createSession(req, db, link.link_id, now);
        if (!session) return outcomePage(409, 'failed', [clear]);
        return redirect(`/${returnTo}`, [clear, clearLinkCookie(), session]);
    }

    // Not linked yet: whoever was signed in in this browser is signed out, and
    // this browser gets a link ticket. The ticket is the sealed __Host-link
    // cookie itself (see openLinkTicket), so nothing about this Discord account
    // is written to D1 (only the counters above, keyed by HMAC).
    const oldSession = cookieValue(req, SESSION_COOKIE);
    if (oldSession) await db.prepare('DELETE FROM auth_sessions WHERE id_hash = ?').bind(await sha256Hex(oldSession)).run();
    const ticket = await seal(cfg, LINK_COOKIE, { d: who.id, u: who.username, r: returnTo, e: now + LINK_TTL, n: randomToken(16) });
    const cookies = [clear, linkCookie(ticket)];
    if (oldSession) cookies.push(clearSessionCookie());
    return redirect('/#/account', cookies);
}

// ---------- Linking a player ----------

/**
 * The link ticket of this browser: { discord_id, discord_name, return_to, expires }
 * from the sealed __Host-link cookie, if it unseals and is well-formed and
 * unexpired; else null. Fields: d = Discord id, u = Discord username, r = return
 * route, e = expiry (epoch ms, also the cookie's Max-Age), n = random nonce.
 *
 * Stateless: no D1 row backs the ticket, so an unlinked Discord account that
 * never links leaves nothing behind except the HMAC-keyed counters. Only the
 * Worker can make one (only after Discord proved the account), and it can't be
 * edited or swapped with the __Host-oauth cookie (sealed, see seal()).
 */
async function openLinkTicket(cfg, req, now) {
    if (!cfg) return null;
    const p = await unseal(cfg, req, LINK_COOKIE);
    if (!p || typeof p.d !== 'string' || !SNOWFLAKE_RE.test(p.d) || typeof p.u !== 'string' || p.u.length > 40) return null;
    if (typeof p.n !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(p.n)) return null;
    if (!Number.isFinite(p.e) || p.e <= now || p.e > now + LINK_TTL) return null;
    return { discord_id: p.d, discord_name: p.u, return_to: safeReturn(p.r), expires: p.e };
}

const badTicket = () => new HttpError(401, 'Your Discord sign-in expired. Sign in with Discord again.', { code: 'link' });

/**
 * A failed player check. Failures are limited per Discord account with the
 * 'verify-discord' counter (HMAC of the Discord id), which every check reserves
 * BEFORE any upstream call: at most LIMITS['verify-discord'] checks per
 * 15-minute window, whichever link cookie they come with (a new sign-in doesn't
 * reset it). The check that uses up the window's budget also clears the link
 * cookie, so the user starts over with Discord (and then waits out the window).
 * No extra write: the counter was already reserved for this check.
 */
async function linkFailed(db, discordKey, now, error) {
    if (await peek(db, 'verify-discord', discordKey, now) < MAX_LINK_FAILS) return error;
    return Object.assign(new HttpError(401, 'Too many failed tries. Sign in with Discord again to start over.', { code: 'link' }),
        { cookies: [clearLinkCookie()] });
}

/** Is `tag` on the latest roster snapshot? (A local read; no upstream call.) */
async function onLatestRoster(db, tag) {
    return !!(await db.prepare('SELECT 1 AS x FROM member_daily WHERE tag = ? AND date = (SELECT MAX(date) FROM member_daily)')
        .bind(tag).first());
}

/**
 * POST /api/auth/link { tag, token } (with the link ticket cookie from the
 * Discord callback) -> links the player to this Discord account and signs in:
 * { user, discordUsername, moved, returnTo }.
 *
 * The in-game token is checked like this: format, a pending ticket, the latest
 * roster (local), then the rate limits are reserved (per IP bucket and
 * site-wide), a LIVE lookup confirms the player is in the clan (before the
 * one-time token is spent), and finally Clash of Clans' verifytoken. A wrong
 * token leaves the ticket usable, so a typo doesn't cost a new Discord sign-in.
 * A player linked to another Discord account is moved here, and that
 * account's sessions end.
 *
 * Single use without a D1 row. A successful link clears the cookie, but a copy
 * of it (another tab, or one captured somehow) stays decryptable until it
 * expires, so a replay must not be able to change anything:
 * - The ticket's Discord account is looked up first: if it is linked already
 *   (which is the case after the first success), the request ends with 409
 *   "already linked" and the cookie is cleared, before any counter, upstream
 *   call or write. Linking a Discord account is therefore done at most once
 *   per link; a replay can't create a second link or move this one.
 * - Moving a player (or creating any link) always needs a FRESH in-game token
 *   that verifytoken accepts right now; tokens are one-time and never stored,
 *   so nothing in a replayed cookie can stand in for one.
 * - Two concurrent requests with the same ticket: the insert below is guarded
 *   by UNIQUE(discord_id) and by the player's primary key (the old link of the
 *   player is only removed if it belongs to ANOTHER Discord account), so at most
 *   one of them links and the other gets 409 without changing anything.
 * The only way a ticket can link again is after the user unlinked within the
 * cookie's 10 minutes, and then only to the same Discord account that Discord
 * just proved, with a fresh in-game token: the same as signing in again.
 */
async function link(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const tag = normalizeTag(body.tag);
    if (!tag) throw new HttpError(400, 'That isn\'t a valid player tag. It looks like #2PQ8VLR0.', { field: 'tag' });
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!API_TOKEN_RE.test(token)) throw new HttpError(400, 'That isn\'t a valid API token. Copy it from the game\'s settings.', { field: 'token' });

    const ticket = await openLinkTicket(discordConfig(env), req, now);
    if (!ticket) throw Object.assign(badTicket(), { cookies: [clearLinkCookie()] });
    const already = await db.prepare('SELECT tag FROM discord_links WHERE discord_id = ?').bind(ticket.discord_id).first();
    if (already) {
        throw new HttpError(409, `This Discord account is already linked to ${already.tag}. Sign in again to use it, or unlink it first.`,
            { code: 'linked', cookies: [clearLinkCookie()] });
    }

    // Cheap local check first: only players on the clan's latest roster can link.
    if (!(await onLatestRoster(db, tag))) {
        throw new HttpError(403, 'That player isn\'t on the clan\'s roster. Only clan members can link a player. If you joined in the last hour, try again after the next hourly update.', { field: 'tag' });
    }
    let api;
    try { api = new CocApi(env); } catch { throw new HttpError(503, 'Checking players isn\'t available right now.'); }

    // Reserve the attempt before any upstream call. Site-wide budget first as a
    // read (refusing costs no write), then per IP bucket and per Discord account
    // (so one account can't use up the site-wide budget), then the budget itself.
    const ipKey = await limitKey(env, 'ip', ipBucket(clientIp(req)));
    const discordKey = await limitKey(env, 'discord', ticket.discord_id);
    if (await peek(db, 'verify-global', 'all', now) >= LIMITS['verify-global']) throw busy(now);
    if (!(await reserve(db, 'verify-ip', ipKey, now))) throw tooMany(now);
    if (!(await reserve(db, 'verify-discord', discordKey, now))) throw tooMany(now, 'Too many player checks for this Discord account.');
    if (!(await reserve(db, 'verify-global', 'all', now))) throw busy(now);

    // The player must be in the clan per a LIVE lookup (done first, so a failure
    // doesn't use up the player's one-time in-game token).
    const cur = await currentRole(env, tag, { now, fresh: true, linking: true });
    if (cur.unconfirmed) throw roleUnavailable();
    if (!cur.role) throw await linkFailed(db, discordKey, now, new HttpError(403, 'That player isn\'t in the clan. Only clan members can link a player.', { field: 'tag' }));

    let status;
    try {
        status = await api.verifyPlayerToken(tag, token);
    } catch (e) {
        console.error('verifytoken failed', e.message);
        if (e.timeout) throw new HttpError(503, 'Clash of Clans didn\'t answer in time. Try again in a minute.');
        throw new HttpError(502, 'Couldn\'t reach Clash of Clans. Try again in a minute.');
    }
    if (status === 'notFound') throw await linkFailed(db, discordKey, now, new HttpError(400, 'No player has that tag.', { field: 'tag' }));
    if (status !== 'ok') {
        throw await linkFailed(db, discordKey, now, new HttpError(400, 'That API token doesn\'t match this player. It changes after each use, so copy a fresh one.', { field: 'token' }));
    }

    // Ownership proven. The ticket has no row to use up: the link itself makes
    // it unusable (see above).
    const previous = await db.prepare('SELECT discord_id FROM discord_links WHERE tag = ?').bind(tag).first();
    const linkId = randomToken(16);
    try {
        // One transaction: the old link of this player (and its sessions) goes, the new one is added.
        // Only a link to ANOTHER Discord account is removed, so if this Discord account got linked
        // meanwhile (another tab, a replayed cookie) UNIQUE(discord_id) or the tag's primary key
        // rolls it all back and the existing link stays as it is.
        await db.batch([
            db.prepare('DELETE FROM auth_sessions WHERE link_id IN (SELECT link_id FROM discord_links WHERE tag = ? AND discord_id <> ?)').bind(tag, ticket.discord_id),
            db.prepare('DELETE FROM discord_links WHERE tag = ? AND discord_id <> ?').bind(tag, ticket.discord_id),
            db.prepare(`INSERT INTO discord_links (tag, discord_id, discord_name, name, link_id, created, updated)
                VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(tag, ticket.discord_id, ticket.discord_name, cur.name, linkId, now, now)
        ]);
    } catch (e) {
        if (/UNIQUE|constraint/i.test(String(e?.message))) {
            throw new HttpError(409, 'This Discord account was just linked to a player. Sign in again.', { code: 'linked', cookies: [clearLinkCookie()] });
        }
        throw e;
    }
    const session = await createSession(req, db, linkId, now);
    if (!session) throw new HttpError(409, 'The link changed while signing in. Sign in again.', { code: 'link' });
    return {
        status: 201,
        body: {
            user: { tag, name: cur.name, role: cur.role, linkedAt: now },
            discordUsername: ticket.discord_name,
            moved: !!previous && previous.discord_id !== ticket.discord_id,
            returnTo: safeReturn(ticket.return_to)
        },
        cookies: [session, clearLinkCookie()]
    };
}

// ---------- Other endpoints ----------

/** GET /api/auth/me -> { user, discordUsername?, link?, signIn } */
async function me(req, env, now) {
    const s = await signedIn(req, env, now);
    const body = { user: s?.user ?? null, signIn: !!discordConfig(env) };
    if (s) body.discordUsername = s.row.discord_name || null;
    else {
        // A pending link step, from the sealed cookie (a ticket whose Discord account got linked meanwhile is used up).
        const t = await openLinkTicket(discordConfig(env), req, now);
        if (t && !(await env.DB.prepare('SELECT 1 AS x FROM discord_links WHERE discord_id = ?').bind(t.discord_id).first())) {
            body.link = { discordUsername: t.discord_name || null, expiresIn: Math.max(0, Math.floor((t.expires - now) / 1000)) };
        }
    }
    return { status: 200, body };
}

/** POST /api/auth/logout -> ends this session and clears a pending link (it is only the cookie) in this browser. */
async function logout(req, env) {
    const s = cookieValue(req, SESSION_COOKIE);
    if (s) await env.DB.prepare('DELETE FROM auth_sessions WHERE id_hash = ?').bind(await sha256Hex(s)).run();
    return { status: 200, body: { ok: true }, cookies: [clearSessionCookie(), clearLinkCookie()] };
}

/** POST /api/auth/logout-all -> ends every session of this account, on every device. */
async function logoutAll(req, env, now) {
    const row = await sessionRow(req, env, now);
    if (!row) throw new HttpError(401, 'Sign in first.');
    await env.DB.prepare('DELETE FROM auth_sessions WHERE link_id = ?').bind(row.link_id).run();
    return { status: 200, body: { ok: true }, cookies: [clearSessionCookie()] };
}

/** POST /api/auth/unlink -> removes the Discord link of this player and ends all its sessions. */
async function unlink(req, env, now) {
    const row = await sessionRow(req, env, now);
    if (!row) throw new HttpError(401, 'Sign in first.');
    const db = env.DB;
    await db.batch([
        db.prepare('DELETE FROM auth_sessions WHERE link_id = ?').bind(row.link_id),
        db.prepare('DELETE FROM discord_links WHERE link_id = ?').bind(row.link_id),
        // Roles are only cached for linked players.
        db.prepare('DELETE FROM role_cache WHERE tag = ?').bind(row.tag)
    ]);
    return { status: 200, body: { ok: true }, cookies: [clearSessionCookie()] };
}

/** GET navigations that answer with redirects or a page (not JSON). */
const NAV_HANDLERS = { 'discord/start': discordStart, 'discord/callback': discordCallback };
const POST_HANDLERS = { link, logout, 'logout-all': logoutAll, unlink };

const authHeaders = (extra = {}) => ({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });

export function errorResponse(e) {
    const status = e instanceof HttpError || (e?.status >= 400 && e?.status < 600) ? e.status : 500;
    const body = status === 500 ? { error: 'Something went wrong.' } : { error: e.message };
    if (e?.field) body.field = e.field;
    if (e?.code) body.code = e.code;
    const headers = new Headers(authHeaders(e?.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {}));
    // Cookies an auth error clears (e.g. a used-up link cookie). Only our own HttpErrors carry them.
    if (e instanceof HttpError && Array.isArray(e.cookies)) for (const c of e.cookies) headers.append('Set-Cookie', c);
    if (status === 500) console.error('auth error', e?.name, e?.message);
    return new Response(JSON.stringify(body), { status, headers });
}

function jsonResult({ status, body, cookies = [] }) {
    const headers = new Headers(authHeaders());
    for (const c of cookies) headers.append('Set-Cookie', c);
    return new Response(JSON.stringify(body), { status, headers });
}

/** Routes /api/auth/<name>. Returns a Response. */
export async function handleAuth(req, env, name) {
    const nav = Object.hasOwn(NAV_HANDLERS, name) ? NAV_HANDLERS[name] : null;
    if (nav) {
        if (req.method !== 'GET') {
            return new Response(JSON.stringify({ error: 'Method not allowed.' }), { status: 405, headers: authHeaders({ Allow: 'GET' }) });
        }
        try {
            // Starting a sign-in never touches D1.
            if (nav !== discordStart) await ensureSchema(env.DB);
            return await nav(req, env, Date.now());
        } catch (e) {
            console.error('sign-in error', e?.name, e?.message);
            return outcomePage(500, 'failed', [clearOauthCookie()]);
        }
    }
    try {
        await ensureSchema(env.DB);
        if (name === 'me') {
            if (!isSafeMethod(req.method)) throw new HttpError(405, 'Method not allowed.');
            return jsonResult(await me(req, env, Date.now()));
        }
        const handler = Object.hasOwn(POST_HANDLERS, name) ? POST_HANDLERS[name] : null;
        if (!handler) throw new HttpError(404, 'Not found.');
        if (req.method !== 'POST') {
            return new Response(JSON.stringify({ error: 'Method not allowed.' }), { status: 405, headers: authHeaders({ Allow: 'POST' }) });
        }
        checkCsrf(req);
        return jsonResult(await handler(req, env, Date.now()));
    } catch (e) {
        return errorResponse(e);
    }
}

/** Deletes expired auth rows (run from the hourly cron). */
export async function cleanupAuth(db, now = Date.now()) {
    await db.batch([
        db.prepare('DELETE FROM auth_sessions WHERE expires <= ?').bind(now),
        // Sessions of links that were removed or moved.
        db.prepare('DELETE FROM auth_sessions WHERE NOT EXISTS (SELECT 1 FROM discord_links l WHERE l.link_id = auth_sessions.link_id)'),
        db.prepare('DELETE FROM auth_limits WHERE win < ?').bind(windowOf(now)),
        // Roles are only trusted for ROLE_TTL, so older entries go (at most about an hour after the lookup).
        db.prepare('DELETE FROM role_cache WHERE checked <= ?').bind(now - ROLE_TTL)
    ]);
}

/**
 * After a new roster snapshot: forget cached roles that no longer match it, so
 * a demotion or departure seen by the collector takes effect at once.
 */
export async function invalidateRoleCache(db, date) {
    await db.prepare(`DELETE FROM role_cache WHERE NOT EXISTS (
        SELECT 1 FROM member_daily m WHERE m.date = ? AND m.tag = role_cache.tag AND m.role = role_cache.role)`).bind(date).run();
}
