/**
 * War plans: who attacks which enemy base in a regular war, who sat it out and
 * the rule settings, shared by the whole clan. Reads are public; writes are for
 * signed-in Leaders and Co-Leaders (checked in index.js). The dashboard's
 * public/js/warPlan.js explains the plan format and checks attacks against it.
 */
import { getMeta, setMeta } from './store.js';

export const DEFAULT_RULES = { openHoursLeft: 8, cleanupSecondAttackOnly: true };
const MAX_BODY = 32 * 1024;

export class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
const bad = (message) => new HttpError(400, message);
const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const short = (x) => JSON.stringify(x)?.slice(0, 24);

async function getDefaults(db) {
    return (await getMeta(db, 'war_plan_defaults')) || { rules: { ...DEFAULT_RULES }, updatedAt: null };
}

/** { defaults: { rules, updatedAt }, plans: { [warId]: plan } } */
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

async function readJson(req) {
    if (+(req.headers.get('Content-Length') || 0) > MAX_BODY) throw new HttpError(413, 'Request body is too large.');
    const text = await req.text();
    if (text.length > MAX_BODY) throw new HttpError(413, 'Request body is too large.');
    try { return JSON.parse(text); } catch { throw bad('Request body must be JSON.'); }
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
    return { strategy, optedOut: out, assignments, rules: validateRules(body.rules) };
}

/** PUT /api/war-plans/:id (regular wars only). Returns the saved plan. */
export async function putWarPlan(db, id, req) {
    const body = await readJson(req);
    const row = await db.prepare('SELECT kind, data FROM wars WHERE id = ? AND ours = 1').bind(id).first();
    if (!row) throw new HttpError(404, 'No tracked war with that id.');
    if (row.kind !== 'regular') throw bad('War plans are for regular wars only.');
    const plan = { ...validatePlan(body, JSON.parse(row.data)), updatedAt: new Date().toISOString() };
    await db.prepare('INSERT OR REPLACE INTO war_plans (war_id, data, updated_at) VALUES (?, ?, ?)')
        .bind(id, JSON.stringify(plan), plan.updatedAt).run();
    return plan;
}

/** PUT /api/war-plans/defaults: the clan-wide default rules, body { rules }. */
export async function putDefaults(db, req) {
    const body = await readJson(req);
    if (!isObj(body)) throw bad('Body must be { "rules": { ... } }.');
    const defaults = { rules: validateRules(body.rules ?? {}), updatedAt: new Date().toISOString() };
    await setMeta(db, 'war_plan_defaults', defaults);
    return defaults;
}
