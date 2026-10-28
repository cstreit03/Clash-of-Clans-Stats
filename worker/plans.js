/**
 * War plans: who attacks which enemy base in a regular war, who sat it out and
 * the rule settings. Private to the clan: reading needs a signed-in clan member,
 * writing a signed-in Leader or Co-Leader (checked in index.js; plans for wars
 * that have ended only the Leader). The dashboard's public/js/warPlan.js
 * explains the plan format and checks attacks against it.
 *
 * Every saved plan records who saved it (updatedBy) and when (updatedAt).
 * Saves are optimistic: the client sends the updatedAt it loaded as
 * expectedUpdatedAt and gets 409 if someone else saved in between.
 *
 * New accounts can't change anything at first: a Discord account linked to a
 * player less than NEW_LINK_WAIT ago, or before the clan's last successful
 * sync, gets 403 (so a clan takeover or a freshly promoted rogue Co-Leader
 * can't rewrite plans the moment they sign up). And a war's plan can only be
 * changed by accounts linked before that war's preparation day started, so a
 * new account plans the NEXT war, never the one already running (this also
 * applies to the default rules while a running war uses them).
 *
 * Once a war ends its rules are frozen: a war without a saved plan gets a copy
 * of the default rules at that moment (frozen: true), so changing the defaults
 * later never rewrites past violation reports.
 */
import { getMeta } from './store.js';
import { parseCocDate } from './coc.js';

export const DEFAULT_RULES = { openHoursLeft: 8, cleanupSecondAttackOnly: true };
const MAX_BODY = 16 * 1024;
const MAX_TARGETS = 2;          // one enemy base per attack
/** How long a newly linked account waits before it can change plans (and a sync must have run since). */
export const NEW_LINK_WAIT = 60 * 60_000;

export class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
const bad = (message) => new HttpError(400, message);
const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const short = (x) => JSON.stringify(x)?.slice(0, 24);

/** Date -> the CoC API's time format ("20261026T004506.000Z"), which sorts like the stored end_time. */
const cocTime = (d) => d.toISOString().replace(/[-:]/g, '');

async function getDefaults(db) {
    return (await getMeta(db, 'war_plan_defaults')) || { rules: { ...DEFAULT_RULES }, updatedAt: null, updatedBy: null };
}

/** { defaults: { rules, updatedAt, updatedBy }, plans: { [warId]: plan } } */
export async function getWarPlans(db) {
    const { results } = await db.prepare('SELECT war_id, data FROM war_plans').all();
    return { defaults: await getDefaults(db), plans: Object.fromEntries(results.map(r => [r.war_id, JSON.parse(r.data)])) };
}

/** { id, plan (null when none is saved), defaults }; 'defaults' returns just the defaults. */
export async function getWarPlan(db, id) {
    if (id === 'defaults') return getDefaults(db);
    const row = await db.prepare('SELECT data FROM war_plans WHERE war_id = ?').bind(id).first();
    return { id, plan: row ? JSON.parse(row.data) : null, defaults: await getDefaults(db) };
}

/** Reads a JSON object body of at most MAX_BODY bytes (streamed, so a lying Content-Length can't get past it). */
export async function readJson(req) {
    const type = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw new HttpError(415, 'Send JSON (Content-Type: application/json).');
    if (Number(req.headers.get('Content-Length')) > MAX_BODY) throw new HttpError(413, 'Request body is too large.');
    let size = 0;
    const chunks = [];
    if (req.body) {
        const reader = req.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_BODY) { await reader.cancel().catch(() => {}); throw new HttpError(413, 'Request body is too large.'); }
            chunks.push(value);
        }
    }
    const bytes = new Uint8Array(size);
    let off = 0;
    for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw bad('Request body must be JSON.'); }
}

export function validateRules(r) {
    if (r === undefined) return { ...DEFAULT_RULES };
    if (!isObj(r)) throw bad('rules must be an object.');
    const hours = r.openHoursLeft ?? DEFAULT_RULES.openHoursLeft;
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0 || hours > 24) throw bad('rules.openHoursLeft must be a number of hours from 0 to 24.');
    const cleanup = r.cleanupSecondAttackOnly ?? DEFAULT_RULES.cleanupSecondAttackOnly;
    if (typeof cleanup !== 'boolean') throw bad('rules.cleanupSecondAttackOnly must be true or false.');
    return { openHoursLeft: hours, cleanupSecondAttackOnly: cleanup };
}

/**
 * Checks a plan against the war's line-ups and returns a clean copy (unknown
 * fields dropped). Every tag must be in this war, opted-out members can't have
 * targets, and each enemy base can be assigned to one member only.
 */
export function validatePlan(body, war) {
    if (!isObj(body)) throw bad('The plan must be a JSON object.');
    const ours = new Set((war.clan?.members || []).map(m => m.tag));
    const theirs = new Set((war.opponent?.members || []).map(m => m.tag));

    const strategy = body.strategy ?? 'mirror';
    if (strategy !== 'mirror' && strategy !== 'custom') throw bad('strategy must be "mirror" or "custom".');

    const optedOut = body.optedOut ?? [];
    if (!Array.isArray(optedOut) || optedOut.length > ours.size) throw bad('optedOut must be a list of line-up member tags.');
    for (const t of optedOut) if (typeof t !== 'string' || !ours.has(t)) throw bad(`optedOut: ${short(t)} is not in this war's line-up.`);
    const out = [...new Set(optedOut)];

    const raw = body.assignments ?? {};
    if (!isObj(raw)) throw bad('assignments must be an object of member tag -> enemy tags.');
    const assignments = {}, taken = new Set();
    for (const [attacker, bases] of Object.entries(raw)) {
        if (!ours.has(attacker)) throw bad(`assignments: ${short(attacker)} is not in this war's line-up.`);
        if (!Array.isArray(bases) || bases.length > theirs.size) throw bad(`assignments: ${short(attacker)} must have a list of enemy tags.`);
        if (!bases.length) continue;
        if (out.includes(attacker)) throw bad(`assignments: ${short(attacker)} is opted out and can't have targets.`);
        for (const b of bases) {
            if (typeof b !== 'string' || !theirs.has(b)) throw bad(`assignments: ${short(b)} is not an enemy base in this war.`);
            if (taken.has(b)) throw bad(`assignments: enemy base ${short(b)} is assigned more than once.`);
            taken.add(b);
        }
        assignments[attacker] = [...bases];
    }
    // One target per attack: count each member's bases, including a mirror base they keep.
    const count = new Map(Object.entries(assignments).map(([a, b]) => [a, b.length]));
    if (strategy === 'mirror') {
        const enemyAt = new Map(war.opponent.members.map(e => [e.mapPosition, e.tag]));
        for (const m of war.clan.members) {
            const base = enemyAt.get(m.mapPosition);
            if (base && !taken.has(base) && !out.includes(m.tag)) count.set(m.tag, (count.get(m.tag) || 0) + 1);
        }
    }
    for (const [a, n] of count) if (n > MAX_TARGETS) throw bad(`assignments: ${short(a)} has ${n} targets; the most is ${MAX_TARGETS}, one per attack.`);
    return { strategy, optedOut: out, assignments, rules: validateRules(body.rules) };
}

/** A war has ended when the API says so, or its end time has passed (the final snapshot may be missing). */
export const warHasEnded = (row, now = new Date()) =>
    row.state === 'warEnded' || (row.state !== 'preparation' && !!row.end_time && parseCocDate(row.end_time) <= now);

/** When the war's preparation day started (falling back to battle day), or null. */
const warStart = (war) => parseCocDate(war.preparationStartTime || war.startTime);

/**
 * Throws 403 while `user`'s account is new: linked less than NEW_LINK_WAIT ago,
 * or no successful sync has finished since it was linked. A user without a link
 * time is refused too (fails closed).
 */
export async function assertSettled(db, user, now = new Date()) {
    const linked = user?.linkedAt;
    if (!Number.isFinite(linked)) throw new HttpError(403, 'Can\'t tell when you signed up. Sign out and in again.');
    const left = linked + NEW_LINK_WAIT - now.getTime();
    if (left > 0) {
        const mins = Math.ceil(left / 60_000);
        throw new HttpError(403, `New sign-ups can make changes an hour after signing up, once the clan has synced: try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
    }
    const synced = Date.parse((await getMeta(db, 'last_success')) || '');
    if (!(synced > linked)) throw new HttpError(403, 'New sign-ups can make changes once the clan has synced since they signed up. Try again after the next hourly sync.');
}

/** True when `user` signed up before `war`'s preparation day started (only then may they plan it). */
export const linkedBeforeWar = (user, war) => {
    const start = warStart(war);
    return !!start && Number.isFinite(user?.linkedAt) && user.linkedAt < start.getTime();
};
const tooNewForWar = () => new HttpError(403, 'This war started before you signed up, so you can\'t change its plan. You can plan the next war.');

const conflict = () => new HttpError(409, 'Someone else saved this plan; reload to see their changes.');

/** A timestamp later than `previous` (so two saves never share one). */
function nextTimestamp(now, previous) {
    const iso = now.toISOString();
    return previous && iso <= previous ? new Date(Date.parse(previous) + 1).toISOString() : iso;
}

/**
 * PUT /api/war-plans/:id (regular wars only). `user` is requireRole's
 * { tag, name, role }. The body is the plan plus expectedUpdatedAt: the
 * updatedAt of the plan the client loaded, or null when it loaded no plan.
 * Returns the saved plan.
 */
export async function putWarPlan(db, id, req, user, now = new Date()) {
    const body = await readJson(req);
    if (!isObj(body)) throw bad('The plan must be a JSON object.');
    if (!Object.hasOwn(body, 'expectedUpdatedAt')) throw bad('expectedUpdatedAt is required: the updatedAt of the plan you loaded, or null for a new plan.');
    const expected = body.expectedUpdatedAt;
    if (expected !== null && (typeof expected !== 'string' || expected.length > 40)) throw bad('expectedUpdatedAt must be a timestamp or null.');

    const row = await db.prepare('SELECT kind, state, end_time, data FROM wars WHERE id = ? AND ours = 1').bind(id).first();
    if (!row) throw new HttpError(404, 'No tracked war with that id.');
    if (row.kind !== 'regular') throw bad('War plans are for regular wars only.');
    if (warHasEnded(row, now) && user?.role !== 'leader') {
        throw new HttpError(403, 'This war has ended, so only the Leader can change its plan.');
    }
    await assertSettled(db, user, now);
    const war = JSON.parse(row.data);
    if (!linkedBeforeWar(user, war)) throw tooNewForWar();
    const plan = validatePlan(body, war);

    const current = await db.prepare('SELECT updated_at FROM war_plans WHERE war_id = ?').bind(id).first();
    if ((current?.updated_at ?? null) !== expected) throw conflict();
    const saved = { ...plan, updatedAt: nextTimestamp(now, current?.updated_at), updatedBy: { tag: user.tag, name: user.name } };
    // The check above gives a clear answer; the conditional write makes it atomic.
    const r = expected === null
        ? await db.prepare('INSERT INTO war_plans (war_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (war_id) DO NOTHING')
            .bind(id, JSON.stringify(saved), saved.updatedAt).run()
        : await db.prepare('UPDATE war_plans SET data = ?, updated_at = ? WHERE war_id = ? AND updated_at = ?')
            .bind(JSON.stringify(saved), saved.updatedAt, id, expected).run();
    if ((r?.meta?.changes ?? 0) !== 1) throw conflict();
    return saved;
}

/**
 * Statement that gives every ended regular war without a plan a frozen copy
 * of `rules` (mirror, nobody opted out). Wars that have a plan keep it.
 */
function freezeStatement(db, rules, now) {
    const at = now.toISOString();
    const frozen = { strategy: 'mirror', optedOut: [], assignments: {}, rules, updatedAt: at, updatedBy: null, frozen: true };
    return db.prepare(`INSERT INTO war_plans (war_id, data, updated_at)
        SELECT w.id, ?, ? FROM wars w
        WHERE w.ours = 1 AND w.kind = 'regular' AND w.state != 'preparation'
          AND (w.state = 'warEnded' OR w.end_time <= ?)
          AND NOT EXISTS (SELECT 1 FROM war_plans p WHERE p.war_id = w.id)`)
        .bind(JSON.stringify(frozen), at, cocTime(now));
}

/** Freezes the current default rules into every ended war without a plan (run by the collector). Returns how many. */
export async function freezeEndedWars(db, now = new Date()) {
    const { rules } = await getDefaults(db);
    const r = await freezeStatement(db, validateRules(rules), now).run();
    return r?.meta?.changes ?? 0;
}

/**
 * PUT /api/war-plans/defaults: the clan-wide default rules, body { rules }.
 * Wars that have ended first get the OLD rules frozen in (same batch), so the
 * new defaults only apply to wars that haven't ended.
 */
export async function putDefaults(db, req, user, now = new Date()) {
    const body = await readJson(req);
    if (!isObj(body)) throw bad('Body must be { "rules": { ... } }.');
    const rules = validateRules(body.rules ?? {});
    await assertSettled(db, user, now);
    // The defaults are the rules of every running war without a saved plan, so
    // they count as changing those wars.
    const { results: running } = await db.prepare(`SELECT w.data FROM wars w
        WHERE w.ours = 1 AND w.kind = 'regular' AND w.state != 'warEnded' AND (w.end_time IS NULL OR w.end_time > ?)
          AND NOT EXISTS (SELECT 1 FROM war_plans p WHERE p.war_id = w.id)`).bind(cocTime(now)).all();
    if (running.some(r => !linkedBeforeWar(user, JSON.parse(r.data)))) {
        throw new HttpError(403, 'The current war uses the default rules and started before you signed up, so you can change them once it ends.');
    }
    const old = await getDefaults(db);
    const defaults = { rules, updatedAt: nextTimestamp(now, old.updatedAt), updatedBy: user ? { tag: user.tag, name: user.name } : null };
    await db.batch([
        freezeStatement(db, validateRules(old.rules), now),
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').bind('war_plan_defaults', JSON.stringify(defaults))
    ]);
    return defaults;
}
