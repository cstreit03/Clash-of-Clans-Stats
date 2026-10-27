/**
 * Clan accounts: sign-up with proof of player ownership, email + password
 * sign-in, sessions, and role checks against the player's CURRENT in-game role.
 *
 * Security model (see README "Accounts: security model"):
 * - Ownership of a player tag is proven with the in-game API token through the
 *   official /players/{tag}/verifytoken endpoint, reached through the RoyaleAPI
 *   proxy (COC_API_BASE). The token is only forwarded, never stored or logged.
 *   Only players on the latest roster snapshot can try, the player must be in
 *   the clan per a LIVE lookup, and upstream calls have a site-wide budget.
 * - Verification yields a random single-use ticket (10 min). Only its SHA-256
 *   is stored. Register / reset consume it before doing anything that could
 *   reveal information about other accounts.
 * - Passwords: NFC-normalised, PBKDF2-SHA256 (PBKDF2_ITERATIONS, default and
 *   maximum 100,000), 16-byte random salt per user; re-hashed on sign-in when
 *   the configured iteration count changes.
 * - Sessions: 32 random bytes in an HttpOnly, Secure, SameSite=Strict
 *   __Host- cookie; only the SHA-256 of the token is stored. Each session
 *   records the account's password version and dies when it changes (reset).
 *   At most MAX_SESSIONS per account.
 * - A session never carries a role. Every check resolves the current role from
 *   the live player endpoint (cached for ROLE_TTL). If the lookup fails,
 *   Leader / Co-Leader access fails closed (503); only non-privileged roles
 *   may come from a recent roster snapshot.
 * - State-changing requests need Origin == request origin and X-Requested-With: fetch.
 * - Rate limits are counters per (scope, key, 15-minute window), reserved with
 *   a single atomic UPSERT BEFORE the expensive or upstream work, so parallel
 *   requests can't overshoot them and each attempt costs at most one D1 write
 *   per counter.
 */
import { CocApi, encodeTag } from './coc.js';
import { ensureSchema } from './schema.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const SESSION_COOKIE = '__Host-session';
const SESSION_IDLE = 30 * DAY;          // sliding expiry
const SESSION_MAX = 90 * DAY;           // absolute lifetime
const SESSION_TOUCH = 60 * MINUTE;      // how often last_seen / expiry are refreshed
const MAX_SESSIONS = 10;                // per account; older ones are dropped
const TICKET_TTL = 10 * MINUTE;
const ROLE_TTL = 5 * MINUTE;            // a successful live lookup is trusted this long
const ROLE_FAIL_TTL = MINUTE;           // a failed lookup isn't retried upstream for this long
const SNAPSHOT_MAX_AGE = 2 * DAY;       // roster fallback (non-privileged roles only) when this fresh

const PBKDF2_MAX = 100_000;             // the maximum Workers' WebCrypto accepts
const PBKDF2_MIN = 1_000;
const PBKDF2_ALG = 'pbkdf2-sha256';

/** Configured PBKDF2 iteration count (env PBKDF2_ITERATIONS, default and max 100,000). */
export function pbkdf2Iterations(env) {
    const n = Number.parseInt(env?.PBKDF2_ITERATIONS, 10);
    if (!Number.isFinite(n)) return PBKDF2_MAX;
    return Math.min(PBKDF2_MAX, Math.max(PBKDF2_MIN, n));
}

export const MAX_BODY = 4096;
const PW_MIN = 10, PW_MAX = 256, EMAIL_MAX = 254;

/**
 * Rate limits: attempts per fixed 15-minute window. Each is a counter row
 * reserved before the work it protects (see reserve()).
 */
const WINDOW = 15 * MINUTE;
const LIMITS = {
    'verify-ip': 10,        // verify calls per IP bucket (each one calls Clash of Clans)
    'verify-global': 60,    // verify calls site-wide: protects the CoC API key
    'login': 5,             // password checks per (account, IP bucket)
    'login-email': 30,      // password checks per account from all IPs (high: distributed guessing only)
    'login-ip': 20,         // password checks per IP bucket, any account
    'login-global': 100,    // password checks site-wide: caps PBKDF2 CPU and D1 writes
    'login-ok': 10          // successful sign-ins per account
};

export const ROLES = ['leader', 'coLeader', 'admin', 'member'];
/** Roles that are never granted from stale data. */
const PRIVILEGED = new Set(['leader', 'coLeader']);
const TAG_RE = /^#[0289PYLQGRJCUV]{3,14}$/;
const API_TOKEN_RE = /^[A-Za-z0-9]{4,64}$/;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const COMMON_PASSWORDS = new Set(['password12', 'password123', 'password1234', '1234567890', '12345678910', '0123456789',
    'qwertyuiop', 'qwerty1234', 'qwerty12345', 'iloveyou12', 'clashofclans', 'clashofclans1', 'clashofclans123',
    'aaaaaaaaaa', '1111111111', '0000000000', 'abcdefghij', 'abcd123456', 'letmein123', 'welcome123', 'passw0rd12']);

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

function b64urlDecode(str) {
    const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, c => c.charCodeAt(0));
}

const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function sha256Hex(text) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
    return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two byte arrays (length is not secret here). */
export function timingSafeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
}

/**
 * Passwords are NFC-normalised first, so the same password typed on devices that
 * compose accented characters differently ("é" vs "e" + combining accent) matches.
 */
const normalizePassword = (pw) => pw.normalize('NFC');

async function pbkdf2(password, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', enc.encode(normalizePassword(password)), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
    return new Uint8Array(bits);
}

export async function hashPassword(password, iterations = PBKDF2_MAX) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await pbkdf2(password, salt, iterations);
    return { alg: PBKDF2_ALG, iterations, salt: b64url(salt), hash: b64url(hash) };
}

export async function verifyPassword(password, user) {
    if (user.pw_alg !== PBKDF2_ALG) return false;
    const hash = await pbkdf2(password, b64urlDecode(user.pw_salt), user.pw_iter);
    return timingSafeEqual(hash, b64urlDecode(user.pw_hash));
}

// Unknown emails still pay for one PBKDF2 run, so timing doesn't reveal which emails exist.
const dummyUser = (iterations) => ({ pw_alg: PBKDF2_ALG, pw_iter: iterations, pw_salt: 'AAAAAAAAAAAAAAAAAAAAAA', pw_hash: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });

// ---------- Input validation ----------

/** "#abc 123", "abc123" -> "#ABC123"; null if it isn't a valid player tag. */
export function normalizeTag(input) {
    if (typeof input !== 'string' || input.length > 32) return null;
    const t = '#' + input.trim().toUpperCase().replace(/^#/, '').replace(/\s+/g, '').replace(/O/g, '0');
    return TAG_RE.test(t) ? t : null;
}

export function normalizeEmail(input) {
    if (typeof input !== 'string') return null;
    const e = input.trim().toLowerCase();
    if (e.length < 3 || e.length > EMAIL_MAX || !EMAIL_RE.test(e)) return null;
    if (e.split('@')[0].length > 64) return null;
    return e;
}

/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(pw, email) {
    if (typeof pw !== 'string') return 'Enter a password.';
    pw = normalizePassword(pw);
    const len = [...pw].length;
    if (len < PW_MIN) return `Use at least ${PW_MIN} characters.`;
    if (len > PW_MAX) return `Use at most ${PW_MAX} characters.`;
    // Control characters are never typed on purpose (and break some password managers).
    if (/[\u0000-\u001f\u007f]/.test(pw)) return 'The password contains characters that can\'t be used.';
    if (!pw.trim()) return 'The password can\'t be only spaces.';
    const lower = pw.toLowerCase();
    if (new Set(pw).size < 4 || COMMON_PASSWORDS.has(lower)) return 'That password is too easy to guess.';
    if (email && (lower === email || lower === email.split('@')[0])) return 'Don\'t use your email as the password.';
    return null;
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

/** Keys are hashed so the table holds no raw IPs or emails. */
const limitKey = (kind, value) => sha256Hex(`${kind}:${value}`);
const windowOf = (now) => Math.floor(now / WINDOW);
const retryAfterSec = (now) => Math.max(1, Math.ceil(((windowOf(now) + 1) * WINDOW - now) / 1000));

function tooMany(now, message = 'Too many attempts.') {
    const retryAfter = retryAfterSec(now);
    const mins = Math.ceil(retryAfter / 60);
    return new HttpError(429, `${message} Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { retryAfter });
}

const busy = (now) => new HttpError(503, 'Too many requests right now. Try again shortly.', { retryAfter: retryAfterSec(now) });

/**
 * Atomically reserves one attempt in counter (scope, key, sub) for the current
 * window: true when it was under `limit` (and, if `totalLimit` is given, the sum
 * over all `sub`s of (scope, key) was under it too), false when it is used up.
 * A single conditional UPSERT, so concurrent requests can never overshoot the
 * limit, and a refused attempt writes nothing.
 */
async function reserve(db, scope, key, now, { sub = '', limit = LIMITS[scope], totalLimit = null } = {}) {
    const r = await db.prepare(`INSERT INTO auth_limits (scope, key, sub, win, n)
        SELECT ?1, ?2, ?3, ?4, 1
        WHERE ?6 IS NULL OR (SELECT COALESCE(SUM(n), 0) FROM auth_limits WHERE scope = ?1 AND key = ?2 AND win = ?4) < ?6
        ON CONFLICT (scope, key, win, sub) DO UPDATE SET n = n + 1 WHERE n < ?5`)
        .bind(scope, key, sub, windowOf(now), limit, totalLimit).run();
    return (r?.meta?.changes ?? 0) > 0;
}

/** Current count of a counter (a read only). */
async function peek(db, scope, key, now, sub = '') {
    const row = await db.prepare('SELECT n FROM auth_limits WHERE scope = ? AND key = ? AND sub = ? AND win = ?')
        .bind(scope, key, sub, windowOf(now)).first();
    return row?.n ?? 0;
}

/** Gives back reservations (a successful sign-in shouldn't count as a failed one). */
function refundStmts(db, now, items) {
    return items.map(([scope, key, sub = '']) => db.prepare(
        'UPDATE auth_limits SET n = n - 1 WHERE scope = ? AND key = ? AND sub = ? AND win = ? AND n > 0')
        .bind(scope, key, sub, windowOf(now)));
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
 */
export async function currentRole(env, tag, { now = Date.now(), fresh = false } = {}) {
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
            await db.prepare('INSERT OR REPLACE INTO role_cache (tag, name, role, in_clan, checked) VALUES (?, ?, ?, ?, ?)')
                .bind(tag, result.name, result.role, inClan ? 1 : 0, now).run();
            return { ...result, source: 'live' };
        } catch (e) {
            failed = true;
            console.error('role check: CoC API unavailable', e.message);
            // Remember the failure (keeping a still-valid positive entry untouched).
            await db.prepare(`INSERT INTO role_cache (tag, name, role, in_clan, checked) VALUES (?, NULL, NULL, -1, ?)
                ON CONFLICT (tag) DO UPDATE SET in_clan = -1, role = NULL, checked = excluded.checked
                WHERE role_cache.in_clan = -1 OR role_cache.checked <= ? OR role_cache.checked > ?`)
                .bind(tag, now, now - ROLE_TTL, now).run().catch(err => console.error('role cache', err.message));
        }
    }
    if (failed) {
        const snap = await rosterRole(db, tag, now);
        const role = snap && ROLES.includes(snap.role) && !PRIVILEGED.has(snap.role) ? snap.role : null;
        return { name: snap?.name ?? cached?.name ?? null, role, source: 'roster', unconfirmed: true };
    }
}

// ---------- Sessions ----------

function sessionCookie(token, maxAgeSec) {
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}
export const clearSessionCookie = () => sessionCookie('', 0);

/** The raw session token from the request's cookie, if it is well-formed. */
function cookieToken(req) {
    const token = parseCookies(req.headers.get('Cookie'))[SESSION_COOKIE];
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/**
 * Issues a fresh session (never reuses one the browser sent, so a planted
 * cookie can't be "upgraded") and deletes the session it replaces. The session
 * is bound to the account's password version: with `pwVer` it is only created
 * if the password hasn't changed since it was checked (returns null otherwise).
 * Keeps at most MAX_SESSIONS per account (newest first).
 */
async function createSession(req, db, tag, now, pwVer = null) {
    const old = cookieToken(req);
    const token = randomToken(32);
    const stmts = [];
    if (old) stmts.push(db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256Hex(old)));
    stmts.push(db.prepare(`INSERT INTO sessions (id_hash, tag, pw_ver, created, expires, last_seen)
        SELECT ?, tag, pw_ver, ?, ?, ? FROM users WHERE tag = ? AND (? IS NULL OR pw_ver = ?)`)
        .bind(await sha256Hex(token), now, now + SESSION_IDLE, now, tag, pwVer, pwVer));
    stmts.push(db.prepare(`DELETE FROM sessions WHERE tag = ? AND id_hash NOT IN (
        SELECT id_hash FROM sessions WHERE tag = ? ORDER BY created DESC, last_seen DESC LIMIT ${MAX_SESSIONS})`).bind(tag, tag));
    const results = await db.batch(stmts);
    if ((results[old ? 1 : 0]?.meta?.changes ?? 0) !== 1) return null;
    return sessionCookie(token, Math.floor(SESSION_MAX / 1000));
}

/** The signed-in user's session row ({ tag, id_hash, ... }) or null. */
async function sessionRow(req, env, now) {
    const token = cookieToken(req);
    if (!token) return null;
    const db = env.DB;
    const id = await sha256Hex(token);
    // The password version must still match: a reset ends every older session.
    const row = await db.prepare(`SELECT s.id_hash, s.tag, s.created, s.expires, s.last_seen, u.name
        FROM sessions s JOIN users u ON u.tag = s.tag AND u.pw_ver = s.pw_ver WHERE s.id_hash = ?`).bind(id).first();
    if (!row) return null;
    if (row.expires <= now) {
        await db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(id).run();
        return null;
    }
    if (now - row.last_seen > SESSION_TOUCH) {
        const expires = Math.min(now + SESSION_IDLE, row.created + SESSION_MAX);
        await db.prepare('UPDATE sessions SET last_seen = ?, expires = ? WHERE id_hash = ?').bind(now, expires, id).run();
    }
    return row;
}

/** { tag, name, role } plus `roleUnconfirmed: true` when the live lookup failed. */
const publicUser = (tag, name, cur) => ({ tag, name, role: cur.role, ...(cur.unconfirmed ? { roleUnconfirmed: true } : {}) });

/**
 * { tag, name, role } for the signed-in user, or null. `role` is the CURRENT
 * clan role (null if the player is no longer in the clan). When Clash of Clans
 * can't be reached, `roleUnconfirmed` is true and `role` is at most a
 * non-privileged role from a recent roster snapshot (never Leader/Co-Leader).
 * Use requireRole() for authorisation.
 */
export async function getSession(req, env) {
    await ensureSchema(env.DB);
    const now = Date.now();
    const row = await sessionRow(req, env, now);
    if (!row) return null;
    const cur = await currentRole(env, row.tag, { now });
    if (cur.source !== 'roster' && cur.name && cur.name !== row.name) {
        await env.DB.prepare('UPDATE users SET name = ? WHERE tag = ?').bind(cur.name, row.tag).run();
    }
    return publicUser(row.tag, cur.name || row.name, cur);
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

// ---------- Endpoint handlers ----------

const ticketFormatOk = (ticket) => typeof ticket === 'string' && /^[A-Za-z0-9_-]{43}$/.test(ticket);

/** The ticket row if `ticket` is valid and unexpired (a read; doesn't use it up). */
async function findTicket(db, ticket, now) {
    if (!ticketFormatOk(ticket)) return null;
    return db.prepare('SELECT id_hash, tag, name, role FROM verify_tickets WHERE id_hash = ? AND expires > ?')
        .bind(await sha256Hex(ticket), now).first();
}

/** Atomically uses up a ticket; false if it expired or another request got it first. */
async function consumeTicket(db, idHash, now) {
    const r = await db.prepare('DELETE FROM verify_tickets WHERE id_hash = ? AND expires > ?').bind(idHash, now).run();
    return (r?.meta?.changes ?? 0) === 1;
}

const badTicket = () => new HttpError(400, 'Your verification expired. Verify your player again with a fresh API token.', { code: 'ticket' });

/** Is `tag` on the latest roster snapshot? (A local read; no upstream call.) */
async function onLatestRoster(db, tag) {
    return !!(await db.prepare('SELECT 1 AS x FROM member_daily WHERE tag = ? AND date = (SELECT MAX(date) FROM member_daily)')
        .bind(tag).first());
}

/** POST /api/auth/verify { tag, token } -> { ticket, tag, name, role, hasAccount, expiresIn } */
async function verify(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const tag = normalizeTag(body.tag);
    if (!tag) throw new HttpError(400, 'That isn\'t a valid player tag. It looks like #2PQ8VLR0.', { field: 'tag' });
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!API_TOKEN_RE.test(token)) throw new HttpError(400, 'That isn\'t a valid API token. Copy it from the game\'s settings.', { field: 'token' });

    // Cheap local check first: only players on the clan's latest roster can have an account.
    if (!(await onLatestRoster(db, tag))) {
        throw new HttpError(403, 'That player isn\'t on the clan\'s roster. Only clan members can have an account. If you joined in the last hour, try again after the next hourly update.', { field: 'tag' });
    }
    let api;
    try { api = new CocApi(env); } catch { throw new HttpError(503, 'Verification isn\'t available right now.'); }

    // Reserve the attempt before any upstream call. Site-wide budget first as a
    // read (refusing costs no write), then per IP bucket, then the budget itself.
    const ipKey = await limitKey('ip', ipBucket(clientIp(req)));
    if (await peek(db, 'verify-global', 'all', now) >= LIMITS['verify-global']) throw busy(now);
    if (!(await reserve(db, 'verify-ip', ipKey, now))) throw tooMany(now);
    if (!(await reserve(db, 'verify-global', 'all', now))) throw busy(now);

    // The player must be in the clan per a LIVE lookup (done first, so a failure
    // doesn't use up the player's one-time in-game token).
    const cur = await currentRole(env, tag, { now, fresh: true });
    if (cur.unconfirmed) throw roleUnavailable();
    if (!cur.role) throw new HttpError(403, 'That player isn\'t in the clan. Only clan members can have an account.', { field: 'tag' });

    let status;
    try {
        status = await api.verifyPlayerToken(tag, token);
    } catch (e) {
        console.error('verifytoken failed', e.message);
        if (e.timeout) throw new HttpError(503, 'Clash of Clans didn\'t answer in time. Try again in a minute.');
        throw new HttpError(502, 'Couldn\'t reach Clash of Clans. Try again in a minute.');
    }
    if (status === 'notFound') throw new HttpError(400, 'No player has that tag.', { field: 'tag' });
    if (status !== 'ok') {
        throw new HttpError(400, 'That API token doesn\'t match this player. It changes after each use, so copy a fresh one.', { field: 'token' });
    }

    const ticket = randomToken(32);
    await db.prepare('INSERT INTO verify_tickets (id_hash, tag, name, role, created, expires) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(await sha256Hex(ticket), tag, cur.name, cur.role, now, now + TICKET_TTL).run();
    const hasAccount = !!(await db.prepare('SELECT 1 AS x FROM users WHERE tag = ?').bind(tag).first());
    return { status: 200, body: { ticket, tag, name: cur.name, role: cur.role, hasAccount, expiresIn: TICKET_TTL / 1000 } };
}

const emailTaken = () => new HttpError(409,
    'That email is already used by another account. To try a different email, verify your player again with a fresh API token.',
    { field: 'email', code: 'reverify' });

/**
 * POST /api/auth/register { ticket, email, password } -> signed in
 *
 * Answers that reveal nothing about other accounts (bad email format, weak
 * password, "this player already has an account" - already shown by verify)
 * leave the ticket usable. Everything after that consumes the ticket FIRST, so
 * "email already used" costs a fresh in-game token: one ticket = one probe.
 */
async function register(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!email) throw new HttpError(400, 'Enter a valid email address.', { field: 'email' });
    const problem = passwordProblem(body.password, email);
    if (problem) throw new HttpError(400, problem, { field: 'password' });

    const t = await findTicket(db, body.ticket, now);
    if (!t) throw badTicket();
    if (await db.prepare('SELECT 1 AS x FROM users WHERE tag = ?').bind(t.tag).first()) {
        throw new HttpError(409, 'This player already has an account. Sign in, or use "Forgot password" to set a new password.', { code: 'hasAccount' });
    }
    if (!(await consumeTicket(db, t.id_hash, now))) throw badTicket();
    if (await db.prepare('SELECT 1 AS x FROM users WHERE email = ?').bind(email).first()) throw emailTaken();

    const pw = await hashPassword(body.password, pbkdf2Iterations(env));
    try {
        await db.prepare(`INSERT INTO users (tag, email, name, pw_alg, pw_iter, pw_salt, pw_hash, pw_ver, created, updated)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`).bind(t.tag, email, t.name, pw.alg, pw.iterations, pw.salt, pw.hash, now, now).run();
    } catch (e) {
        if (/UNIQUE|constraint/i.test(String(e.message))) {
            if (/email/i.test(String(e.message))) throw emailTaken();
            throw new HttpError(409, 'This player already has an account. Sign in, or use "Forgot password" to set a new password.', { code: 'reverify' });
        }
        throw e;
    }
    const cookie = await createSession(req, db, t.tag, now);
    return { status: 201, body: { user: { tag: t.tag, name: t.name, role: t.role } }, cookie };
}

/**
 * POST /api/auth/login { email, password } -> signed in
 *
 * Every password check is counted BEFORE hashing (so a burst of parallel
 * requests, or a request killed mid-hash, still counts) per (account, IP
 * bucket), per IP bucket, per account overall (high) and site-wide. A
 * successful sign-in gives its reservations back.
 */
async function login(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const wrong = () => new HttpError(401, 'Email or password is wrong.');
    if (!email || !password || password.length > PW_MAX * 4) throw wrong();   // no hashing, nothing to count

    const ipKey = await limitKey('ip', ipBucket(clientIp(req)));
    const emailKey = await limitKey('email', email);
    if (await peek(db, 'login-global', 'all', now) >= LIMITS['login-global']) throw busy(now);
    if (!(await reserve(db, 'login', emailKey, now, { sub: ipKey, totalLimit: LIMITS['login-email'] }))) {
        if (await peek(db, 'login', emailKey, now, ipKey) >= LIMITS.login) throw tooMany(now);
        throw tooMany(now, 'Too many sign-in attempts for this account. Use "Forgot password" to sign in now, or wait.');
    }
    if (!(await reserve(db, 'login-ip', ipKey, now))) throw tooMany(now);
    if (!(await reserve(db, 'login-global', 'all', now))) throw busy(now);

    const iterations = pbkdf2Iterations(env);
    const user = await db.prepare('SELECT tag, name, pw_alg, pw_iter, pw_salt, pw_hash, pw_ver FROM users WHERE email = ?').bind(email).first();
    const ok = await verifyPassword(password, user || dummyUser(iterations)) && !!user;
    if (!ok) throw wrong();

    await db.batch(refundStmts(db, now, [['login', emailKey, ipKey], ['login-ip', ipKey], ['login-global', 'all']]));
    if (!(await reserve(db, 'login-ok', await limitKey('tag', user.tag), now))) {
        throw tooMany(now, 'You\'ve signed in too many times recently.');
    }
    // Upgrade the stored hash when PBKDF2_ITERATIONS changed (only if the password is still the one just checked).
    if (user.pw_iter !== iterations || user.pw_alg !== PBKDF2_ALG) {
        const pw = await hashPassword(password, iterations);
        await db.prepare(`UPDATE users SET pw_alg = ?, pw_iter = ?, pw_salt = ?, pw_hash = ?
            WHERE tag = ? AND pw_ver = ? AND pw_hash = ?`).bind(pw.alg, pw.iterations, pw.salt, pw.hash, user.tag, user.pw_ver, user.pw_hash).run();
    }
    // Only if the password hasn't been reset since it was checked.
    const cookie = await createSession(req, db, user.tag, now, user.pw_ver);
    if (!cookie) throw wrong();
    const cur = await currentRole(env, user.tag, { now });
    return { status: 200, body: { user: publicUser(user.tag, cur.name || user.name, cur) }, cookie };
}

/** POST /api/auth/logout -> deletes this session */
async function logout(req, env) {
    const token = cookieToken(req);
    if (token) {
        await env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256Hex(token)).run();
    }
    return { status: 200, body: { ok: true }, cookie: clearSessionCookie() };
}

/**
 * POST /api/auth/reset { ticket, password } -> new password, every other session
 * ended (the password version changes), signed in. Not subject to sign-in limits.
 */
async function reset(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const t = await findTicket(db, body.ticket, now);
    if (!t) throw badTicket();
    const user = await db.prepare('SELECT tag, email FROM users WHERE tag = ?').bind(t.tag).first();
    if (!user) throw new HttpError(404, 'This player doesn\'t have an account yet. Create one instead.', { code: 'noAccount' });
    const problem = passwordProblem(body.password, user.email);
    if (problem) throw new HttpError(400, problem, { field: 'password' });

    if (!(await consumeTicket(db, t.id_hash, now))) throw badTicket();
    const pw = await hashPassword(body.password, pbkdf2Iterations(env));
    await db.batch([
        db.prepare('UPDATE users SET pw_alg = ?, pw_iter = ?, pw_salt = ?, pw_hash = ?, pw_ver = pw_ver + 1, updated = ? WHERE tag = ?')
            .bind(pw.alg, pw.iterations, pw.salt, pw.hash, now, t.tag),
        db.prepare('DELETE FROM sessions WHERE tag = ?').bind(t.tag),
        // Lifts the per-account sign-in limit.
        db.prepare("DELETE FROM auth_limits WHERE scope = 'login' AND key = ?").bind(await limitKey('email', user.email))
    ]);
    const cookie = await createSession(req, db, t.tag, now);
    return { status: 200, body: { user: { tag: t.tag, name: t.name, role: t.role } }, cookie };
}

const HANDLERS = { verify, register, login, logout, reset };

const authHeaders = (extra = {}) => ({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });

export function errorResponse(e) {
    const status = e instanceof HttpError || (e?.status >= 400 && e?.status < 600) ? e.status : 500;
    const body = status === 500 ? { error: 'Something went wrong.' } : { error: e.message };
    if (e?.field) body.field = e.field;
    if (e?.code) body.code = e.code;
    const headers = authHeaders(e?.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {});
    if (status === 500) console.error('auth error', e?.name, e?.message);
    return new Response(JSON.stringify(body), { status, headers });
}

/** Routes /api/auth/<name>. Returns a Response. */
export async function handleAuth(req, env, name) {
    try {
        await ensureSchema(env.DB);
        if (name === 'me') {
            if (!isSafeMethod(req.method)) throw new HttpError(405, 'Method not allowed.');
            const user = await getSession(req, env);
            return new Response(JSON.stringify({ user }), { headers: authHeaders() });
        }
        const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : null;
        if (!handler) throw new HttpError(404, 'Not found.');
        if (req.method !== 'POST') {
            return new Response(JSON.stringify({ error: 'Method not allowed.' }), { status: 405, headers: authHeaders({ Allow: 'POST' }) });
        }
        checkCsrf(req);
        const { status, body, cookie } = await handler(req, env, Date.now());
        const headers = new Headers(authHeaders());
        if (cookie) headers.append('Set-Cookie', cookie);
        return new Response(JSON.stringify(body), { status, headers });
    } catch (e) {
        return errorResponse(e);
    }
}

/** Deletes expired auth rows (run from the hourly cron). */
export async function cleanupAuth(db, now = Date.now()) {
    await db.batch([
        db.prepare('DELETE FROM sessions WHERE expires <= ?').bind(now),
        // Sessions from before a password reset (or of deleted accounts).
        db.prepare('DELETE FROM sessions WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.tag = sessions.tag AND u.pw_ver = sessions.pw_ver)'),
        db.prepare('DELETE FROM verify_tickets WHERE expires <= ?').bind(now),
        db.prepare('DELETE FROM auth_limits WHERE win < ?').bind(windowOf(now)),
        db.prepare('DELETE FROM role_cache WHERE checked <= ?').bind(now - DAY)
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
