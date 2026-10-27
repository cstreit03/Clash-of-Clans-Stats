/**
 * Clan accounts: sign-up with proof of player ownership, email + password
 * sign-in, sessions, and role checks against the player's CURRENT in-game role.
 *
 * Security model (see README "Accounts"):
 * - Ownership of a player tag is proven with the in-game API token through the
 *   official /players/{tag}/verifytoken endpoint. The token is only forwarded,
 *   never stored or logged.
 * - Verification yields a random single-use ticket (10 min). Only its SHA-256
 *   is stored. Register / reset consume it.
 * - Passwords: PBKDF2-SHA256, 100,000 iterations, 16-byte random salt per user.
 * - Sessions: 32 random bytes in an HttpOnly, Secure, SameSite=Strict
 *   __Host- cookie; only the SHA-256 of the token is stored.
 * - A session never carries a role. Every check resolves the current role from
 *   the live player endpoint (cached for ROLE_TTL), falling back to the latest
 *   roster snapshot when the API is unavailable.
 * - State-changing requests need Origin == request origin and X-Requested-With: fetch.
 * - Failed attempts are rate limited per IP and per account / player tag.
 */
import { CocApi, encodeTag } from './coc.js';
import { ensureSchema } from './schema.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const SESSION_COOKIE = '__Host-session';
const SESSION_IDLE = 30 * DAY;          // sliding expiry
const SESSION_MAX = 90 * DAY;           // absolute lifetime
const SESSION_TOUCH = 60 * MINUTE;      // how often last_seen / expiry are refreshed
const TICKET_TTL = 10 * MINUTE;
const ROLE_TTL = 5 * MINUTE;
const SNAPSHOT_MAX_AGE = 2 * DAY;       // roster fallback only when the snapshot is this fresh

const PBKDF2_ITERATIONS = 100_000;      // the maximum Workers' WebCrypto accepts
const PBKDF2_ALG = 'pbkdf2-sha256';

export const MAX_BODY = 4096;
const PW_MIN = 10, PW_MAX = 256, EMAIL_MAX = 254;

/** Attempts allowed per window before a temporary lockout. */
const WINDOW = 15 * MINUTE;
const LIMITS = {
    'verify-ip': 10,        // every verify call (each one hits the CoC API)
    'verify-tag': 5,        // wrong in-game tokens for one player
    'login-ip': 20,         // wrong passwords from one IP
    'login-email': 5,       // wrong passwords for one account
    'ticket-ip': 10         // bad / expired tickets and taken emails on register/reset
};

export const ROLES = ['leader', 'coLeader', 'admin', 'member'];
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

async function pbkdf2(password, salt, iterations) {
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
    return new Uint8Array(bits);
}

export async function hashPassword(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
    return { alg: PBKDF2_ALG, iterations: PBKDF2_ITERATIONS, salt: b64url(salt), hash: b64url(hash) };
}

export async function verifyPassword(password, user) {
    if (user.pw_alg !== PBKDF2_ALG) return false;
    const hash = await pbkdf2(password, b64urlDecode(user.pw_salt), user.pw_iter);
    return timingSafeEqual(hash, b64urlDecode(user.pw_hash));
}

// Unknown emails still pay for one PBKDF2 run, so timing doesn't reveal which emails exist.
const DUMMY_USER = { pw_alg: PBKDF2_ALG, pw_iter: PBKDF2_ITERATIONS, pw_salt: 'AAAAAAAAAAAAAAAAAAAAAA', pw_hash: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };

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
const attemptKey = (scope, value) => sha256Hex(`${scope}:${value}`);

async function countAttempts(db, scope, value, now) {
    const row = await db.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM auth_attempts WHERE scope = ? AND key = ? AND at > ?')
        .bind(scope, await attemptKey(scope, value), now - WINDOW).first();
    return { n: row?.n || 0, first: row?.first || now };
}

/** Throws 429 when `scope` is locked for `value`. */
async function checkLimit(db, scope, value, now) {
    const { n, first } = await countAttempts(db, scope, value, now);
    if (n >= LIMITS[scope]) {
        const retryAfter = Math.max(1, Math.ceil((first + WINDOW - now) / 1000));
        throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(retryAfter / 60)} minute${retryAfter > 60 ? 's' : ''}.`, { retryAfter });
    }
}

async function recordAttempt(db, scope, value, now) {
    await db.prepare('INSERT INTO auth_attempts (scope, key, at) VALUES (?, ?, ?)')
        .bind(scope, await attemptKey(scope, value), now).run();
}

async function clearAttempts(db, scope, value) {
    await db.prepare('DELETE FROM auth_attempts WHERE scope = ? AND key = ?').bind(scope, await attemptKey(scope, value)).run();
}

// ---------- Current role ----------

/**
 * The player's current clan role: { name, role } where role is null when the
 * player isn't in the clan (or can't be confirmed). Live from the CoC API,
 * cached for ROLE_TTL; falls back to a recent roster snapshot if the API fails.
 */
export async function currentRole(env, tag, { now = Date.now(), fresh = false } = {}) {
    const db = env.DB;
    if (!fresh) {
        const cached = await db.prepare('SELECT name, role, in_clan, checked FROM role_cache WHERE tag = ?').bind(tag).first();
        if (cached && now - cached.checked < ROLE_TTL && cached.checked <= now) {
            return { name: cached.name, role: cached.in_clan ? cached.role : null, source: 'cache' };
        }
    }
    try {
        const player = await new CocApi(env).get(`/players/${encodeTag(tag)}`);
        const inClan = !!player && player.clan?.tag === env.CLAN_TAG && ROLES.includes(player.role);
        const result = { name: player?.name ?? null, role: inClan ? player.role : null };
        await db.prepare('INSERT OR REPLACE INTO role_cache (tag, name, role, in_clan, checked) VALUES (?, ?, ?, ?, ?)')
            .bind(tag, result.name, result.role, inClan ? 1 : 0, now).run();
        return { ...result, source: 'live' };
    } catch (e) {
        console.error('role check: CoC API unavailable, using roster snapshot', e.message);
    }
    const snap = await db.prepare(`SELECT name, role, date FROM member_daily
        WHERE tag = ? AND date = (SELECT MAX(date) FROM member_daily)`).bind(tag).first();
    const latest = await db.prepare('SELECT MAX(date) AS d FROM member_daily').first();
    const snapshotFresh = latest?.d && now - Date.parse(`${latest.d}T00:00:00Z`) <= SNAPSHOT_MAX_AGE;
    if (snap && snapshotFresh && ROLES.includes(snap.role)) return { name: snap.name, role: snap.role, source: 'roster' };
    return { name: snap?.name ?? null, role: null, source: 'roster' };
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
 * cookie can't be "upgraded") and deletes the session it replaces.
 */
async function createSession(req, db, tag, now) {
    const old = cookieToken(req);
    if (old) await db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256Hex(old)).run();
    const token = randomToken(32);
    await db.prepare('INSERT INTO sessions (id_hash, tag, created, expires, last_seen) VALUES (?, ?, ?, ?, ?)')
        .bind(await sha256Hex(token), tag, now, now + SESSION_IDLE, now).run();
    return sessionCookie(token, Math.floor(SESSION_MAX / 1000));
}

/** The signed-in user's session row ({ tag, id_hash, ... }) or null. */
async function sessionRow(req, env, now) {
    const token = cookieToken(req);
    if (!token) return null;
    const db = env.DB;
    const id = await sha256Hex(token);
    const row = await db.prepare(`SELECT s.id_hash, s.tag, s.created, s.expires, s.last_seen, u.name
        FROM sessions s JOIN users u ON u.tag = s.tag WHERE s.id_hash = ?`).bind(id).first();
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

/**
 * { tag, name, role } for the signed-in user, or null. `role` is the CURRENT
 * clan role (null if the player is no longer in the clan).
 */
export async function getSession(req, env) {
    await ensureSchema(env.DB);
    const now = Date.now();
    const row = await sessionRow(req, env, now);
    if (!row) return null;
    const cur = await currentRole(env, row.tag, { now });
    if (cur.name && cur.name !== row.name) {
        await env.DB.prepare('UPDATE users SET name = ? WHERE tag = ?').bind(cur.name, row.tag).run();
    }
    return { tag: row.tag, name: cur.name || row.name, role: cur.role };
}

/**
 * Resolves { tag, name, role } when the request is signed in and the user's
 * current role is in `roles`; otherwise throws an Error with .status 401/403.
 * Non-GET requests must also pass the CSRF check.
 */
export async function requireRole(req, env, roles) {
    checkCsrf(req);
    const session = await getSession(req, env);
    if (!session) throw new HttpError(401, 'Sign in first.');
    if (!session.role || !roles.includes(session.role)) throw new HttpError(403, 'Your clan role doesn\'t allow this.');
    return session;
}

// ---------- Endpoint handlers ----------

/** Shared by the handlers: the ticket row if `ticket` is valid and unexpired. */
async function findTicket(db, ticket, now) {
    if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
    return db.prepare('SELECT id_hash, tag, name, role FROM verify_tickets WHERE id_hash = ? AND expires > ?')
        .bind(await sha256Hex(ticket), now).first();
}

/** Atomically uses up a ticket; false if another request got it first. */
async function consumeTicket(db, idHash) {
    const r = await db.prepare('DELETE FROM verify_tickets WHERE id_hash = ?').bind(idHash).run();
    return (r?.meta?.changes ?? 0) === 1;
}

const badTicket = () => new HttpError(400, 'Your verification expired. Verify your player again with a fresh API token.', { code: 'ticket' });

/** POST /api/auth/verify { tag, token } -> { ticket, tag, name, role, hasAccount, expiresIn } */
async function verify(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const tag = normalizeTag(body.tag);
    if (!tag) throw new HttpError(400, 'That isn\'t a valid player tag. It looks like #2PQ8VLR0.', { field: 'tag' });
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!API_TOKEN_RE.test(token)) throw new HttpError(400, 'That isn\'t a valid API token. Copy it from the game\'s settings.', { field: 'token' });

    const ip = clientIp(req);
    await checkLimit(db, 'verify-ip', ip, now);
    await checkLimit(db, 'verify-tag', tag, now);
    await recordAttempt(db, 'verify-ip', ip, now);

    let api;
    try { api = new CocApi(env); } catch { throw new HttpError(503, 'Verification isn\'t available right now.'); }
    let status;
    try {
        status = await api.verifyPlayerToken(tag, token);
    } catch (e) {
        console.error('verifytoken failed', e.message);
        throw new HttpError(502, 'Couldn\'t reach Clash of Clans. Try again in a minute.');
    }
    if (status === 'notFound') {
        await recordAttempt(db, 'verify-tag', tag, now);
        throw new HttpError(400, 'No player has that tag.', { field: 'tag' });
    }
    if (status !== 'ok') {
        await recordAttempt(db, 'verify-tag', tag, now);
        throw new HttpError(400, 'That API token doesn\'t match this player. It changes after each use, so copy a fresh one.', { field: 'token' });
    }

    const cur = await currentRole(env, tag, { now, fresh: true });
    if (!cur.role) throw new HttpError(403, 'That player isn\'t in the clan. Only clan members can have an account.', { field: 'tag' });
    await clearAttempts(db, 'verify-tag', tag);

    const ticket = randomToken(32);
    await db.prepare('INSERT INTO verify_tickets (id_hash, tag, name, role, created, expires) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(await sha256Hex(ticket), tag, cur.name, cur.role, now, now + TICKET_TTL).run();
    const hasAccount = !!(await db.prepare('SELECT 1 AS x FROM users WHERE tag = ?').bind(tag).first());
    return { status: 200, body: { ticket, tag, name: cur.name, role: cur.role, hasAccount, expiresIn: TICKET_TTL / 1000 } };
}

/** POST /api/auth/register { ticket, email, password } -> signed in */
async function register(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    if (!email) throw new HttpError(400, 'Enter a valid email address.', { field: 'email' });
    const problem = passwordProblem(body.password, email);
    if (problem) throw new HttpError(400, problem, { field: 'password' });

    const ip = clientIp(req);
    await checkLimit(db, 'ticket-ip', ip, now);
    const t = await findTicket(db, body.ticket, now);
    if (!t) { await recordAttempt(db, 'ticket-ip', ip, now); throw badTicket(); }
    if (await db.prepare('SELECT 1 AS x FROM users WHERE tag = ?').bind(t.tag).first()) {
        throw new HttpError(409, 'This player already has an account. Sign in, or use "Forgot password" to set a new password.', { code: 'hasAccount' });
    }
    if (await db.prepare('SELECT 1 AS x FROM users WHERE email = ?').bind(email).first()) {
        // Only someone holding a fresh ticket for a clan member gets here, and it counts toward the IP limit.
        await recordAttempt(db, 'ticket-ip', ip, now);
        throw new HttpError(409, 'That email is already used by another account.', { field: 'email' });
    }
    const pw = await hashPassword(body.password);
    if (!(await consumeTicket(db, t.id_hash))) throw badTicket();
    try {
        await db.prepare(`INSERT INTO users (tag, email, name, pw_alg, pw_iter, pw_salt, pw_hash, created, updated)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(t.tag, email, t.name, pw.alg, pw.iterations, pw.salt, pw.hash, now, now).run();
    } catch (e) {
        if (/UNIQUE|constraint/i.test(String(e.message))) throw new HttpError(409, 'An account already exists for this player or email.');
        throw e;
    }
    const cookie = await createSession(req, db, t.tag, now);
    return { status: 201, body: { user: { tag: t.tag, name: t.name, role: t.role } }, cookie };
}

/** POST /api/auth/login { email, password } -> signed in */
async function login(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const ip = clientIp(req);
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const wrong = () => new HttpError(401, 'Email or password is wrong.');

    await checkLimit(db, 'login-ip', ip, now);
    if (email) await checkLimit(db, 'login-email', email, now);
    if (!email || !password || password.length > PW_MAX * 4) {
        await recordAttempt(db, 'login-ip', ip, now);
        throw wrong();
    }
    const user = await db.prepare('SELECT tag, name, pw_alg, pw_iter, pw_salt, pw_hash FROM users WHERE email = ?').bind(email).first();
    const ok = await verifyPassword(password, user || DUMMY_USER) && !!user;
    if (!ok) {
        await recordAttempt(db, 'login-ip', ip, now);
        await recordAttempt(db, 'login-email', email, now);
        throw wrong();
    }
    await clearAttempts(db, 'login-email', email);
    const cookie = await createSession(req, db, user.tag, now);
    const cur = await currentRole(env, user.tag, { now });
    return { status: 200, body: { user: { tag: user.tag, name: cur.name || user.name, role: cur.role } }, cookie };
}

/** POST /api/auth/logout -> deletes this session */
async function logout(req, env) {
    const token = cookieToken(req);
    if (token) {
        await env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256Hex(token)).run();
    }
    return { status: 200, body: { ok: true }, cookie: clearSessionCookie() };
}

/** POST /api/auth/reset { ticket, password } -> new password, other sessions revoked, signed in */
async function reset(req, env, now) {
    const db = env.DB;
    const body = await readJson(req);
    const ip = clientIp(req);
    await checkLimit(db, 'ticket-ip', ip, now);
    const t = await findTicket(db, body.ticket, now);
    if (!t) { await recordAttempt(db, 'ticket-ip', ip, now); throw badTicket(); }
    const user = await db.prepare('SELECT tag, email FROM users WHERE tag = ?').bind(t.tag).first();
    if (!user) throw new HttpError(404, 'This player doesn\'t have an account yet. Create one instead.', { code: 'noAccount' });
    const problem = passwordProblem(body.password, user.email);
    if (problem) throw new HttpError(400, problem, { field: 'password' });

    const pw = await hashPassword(body.password);
    if (!(await consumeTicket(db, t.id_hash))) throw badTicket();
    await db.batch([
        db.prepare('UPDATE users SET pw_alg = ?, pw_iter = ?, pw_salt = ?, pw_hash = ?, updated = ? WHERE tag = ?')
            .bind(pw.alg, pw.iterations, pw.salt, pw.hash, now, t.tag),
        db.prepare('DELETE FROM sessions WHERE tag = ?').bind(t.tag)
    ]);
    await clearAttempts(db, 'login-email', user.email);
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
        db.prepare('DELETE FROM verify_tickets WHERE expires <= ?').bind(now),
        db.prepare('DELETE FROM auth_attempts WHERE at <= ?').bind(now - WINDOW),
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
