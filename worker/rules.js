/**
 * Clan rules: the clan's own promotion / demotion / kick rules, the "needs action"
 * decisions leaders made on them, and Discord reminders for attacks left in war.
 *
 * Reading the rules needs a signed-in clan member (so everyone can see them);
 * changing anything needs a signed-in Leader or Co-Leader whose account has
 * settled (plans.assertSettled), checked in index.js and here.
 *
 * The Discord webhook is a secret: it is either the DISCORD_WEBHOOK_URL Worker
 * secret or one a leader pasted (kept in the meta table). It is never sent back
 * to the browser, only whether one is set and where from.
 *
 * Reminders are sent by the 5-minute cron: for each war on battle day (CWL too
 * when includeCwl), once per configured "hours before the end", listing who still
 * has attacks left (with a Discord mention when the player has linked their
 * Discord account here). Each send is claimed with a meta row first, so
 * overlapping cron runs never send twice.
 */
import { getMeta, setMeta } from './store.js';
import { readJson, HttpError, assertSettled } from './plans.js';
import { parseCocDate } from './coc.js';

/** What a rule can check (the dashboard's public/js/rules.js evaluates them). */
export const METRICS = ['games_at_least', 'games_below', 'war_missed', 'cwl_missed', 'inactive_days', 'raid_missed'];
export const ACTIONS = ['promote', 'demote', 'kick', 'warn'];
export const RULE_ROLES = ['member', 'admin', 'coLeader'];
export const REMINDER_HOURS = [12, 8, 4, 2, 1, 0.5];
const MAX_RULES = 20;
const SEND_WINDOW = 20 * 60_000;      // a reminder is still sent up to 20 minutes after its time
const DISCORD_TIMEOUT_MS = 8000;
const WEBHOOK_RE = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/;

/** The clan's rules as the user described them; leaders can change everything. */
export const DEFAULT_CONFIG = {
    rules: [
        { id: 'promote-games', metric: 'games_at_least', value: 4000, action: 'promote', appliesTo: ['member'], enabled: true, note: 'Member to Elder' },
        { id: 'demote-war', metric: 'war_missed', value: 1, action: 'demote', appliesTo: ['admin'], enabled: true, note: '' },
        { id: 'kick-games', metric: 'games_below', value: 1, action: 'kick', appliesTo: ['member', 'admin'], enabled: true, note: 'Didn\'t do Clan Games' },
        { id: 'demote-cwl', metric: 'cwl_missed', value: 1, action: 'demote', appliesTo: ['admin'], enabled: true, note: '' }
    ],
    reminders: { enabled: false, hours: [4, 1, 0.5], includeCwl: true, mention: true },
    // CWL bonus medals: rank by total stars ('stars') or stars per attack ('avg', with a minimum of attacks).
    bonus: { rankBy: 'stars', minAttacks: 4 },
    updatedAt: null,
    updatedBy: null
};

const bad = (message) => new HttpError(400, message);
const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const conflict = () => new HttpError(409, 'Someone else changed the rules; reload to see their changes.');

export async function getConfig(db) {
    const saved = await getMeta(db, 'clan_rules');
    // Rules saved before a setting existed get its default.
    return saved ? { ...saved, bonus: saved.bonus || { ...DEFAULT_CONFIG.bonus } } : structuredClone(DEFAULT_CONFIG);
}

async function webhookUrl(env) {
    if (env.DISCORD_WEBHOOK_URL) return { url: env.DISCORD_WEBHOOK_URL, source: 'secret' };
    const saved = await getMeta(env.DB, 'discord_webhook');
    return saved?.url ? { url: saved.url, source: 'saved', by: saved.by, at: saved.at } : null;
}

/** GET /api/rules: the rules for any member; leaders also get the webhook status and their decisions. */
export async function getRules(env, user) {
    const config = await getConfig(env.DB);
    const out = { config };
    if (['leader', 'coLeader'].includes(user?.role)) {
        const hook = await webhookUrl(env);
        out.webhook = hook ? { set: true, source: hook.source, by: hook.by || null, at: hook.at || null } : { set: false };
        const { results } = await env.DB.prepare('SELECT key, status, by, at FROM rule_actions ORDER BY at DESC LIMIT 500').all();
        out.actions = Object.fromEntries(results.map(r => [r.key, { status: r.status, by: r.by ? JSON.parse(r.by) : null, at: r.at }]));
    }
    return out;
}

function validateRule(r, i) {
    if (!isObj(r)) throw bad(`Rule ${i + 1} must be an object.`);
    const id = String(r.id ?? '');
    if (!/^[a-z0-9-]{1,32}$/.test(id)) throw bad(`Rule ${i + 1} needs an id of lowercase letters, digits and dashes.`);
    if (!METRICS.includes(r.metric)) throw bad(`Rule ${i + 1}: unknown condition.`);
    if (!ACTIONS.includes(r.action)) throw bad(`Rule ${i + 1}: unknown action.`);
    const value = Number(r.value);
    if (!Number.isInteger(value) || value < 0 || value > 1_000_000) throw bad(`Rule ${i + 1}: the number must be a whole number from 0 to 1,000,000.`);
    const appliesTo = Array.isArray(r.appliesTo) ? [...new Set(r.appliesTo)].filter(x => RULE_ROLES.includes(x)) : [];
    if (!appliesTo.length) throw bad(`Rule ${i + 1}: pick at least one role it applies to.`);
    const note = String(r.note ?? '').trim();
    if (note.length > 120) throw bad(`Rule ${i + 1}: keep the note under 120 characters.`);
    return { id, metric: r.metric, value, action: r.action, appliesTo, enabled: r.enabled !== false, note };
}

function validateReminders(r) {
    if (!isObj(r)) throw bad('reminders must be an object.');
    const hours = Array.isArray(r.hours) ? [...new Set(r.hours.map(Number))].filter(h => REMINDER_HOURS.includes(h)).sort((a, b) => b - a) : [];
    return { enabled: r.enabled === true, hours, includeCwl: r.includeCwl !== false, mention: r.mention !== false };
}

function validateBonus(b) {
    if (!isObj(b)) throw bad('bonus must be an object.');
    if (b.rankBy !== 'stars' && b.rankBy !== 'avg') throw bad('bonus.rankBy must be "stars" or "avg".');
    const min = Number(b.minAttacks ?? DEFAULT_CONFIG.bonus.minAttacks);
    if (!Number.isInteger(min) || min < 1 || min > 7) throw bad('bonus.minAttacks must be a whole number from 1 to 7.');
    return { rankBy: b.rankBy, minAttacks: min };
}

/** PUT /api/rules: body { rules, reminders, bonus, expectedUpdatedAt }. */
export async function putRules(env, req, user, now = new Date()) {
    const body = await readJson(req);
    if (!isObj(body)) throw bad('Send { rules, reminders, bonus, expectedUpdatedAt }.');
    if (!Array.isArray(body.rules) || body.rules.length > MAX_RULES) throw bad(`rules must be a list of at most ${MAX_RULES}.`);
    const rules = body.rules.map(validateRule);
    if (new Set(rules.map(r => r.id)).size !== rules.length) throw bad('Two rules share an id.');
    const reminders = validateReminders(body.reminders ?? DEFAULT_CONFIG.reminders);
    const bonus = validateBonus(body.bonus ?? DEFAULT_CONFIG.bonus);
    await assertSettled(env.DB, user, now);

    const db = env.DB;
    const current = await getMeta(db, 'clan_rules');
    const expected = body.expectedUpdatedAt ?? null;
    if ((current?.updatedAt ?? null) !== expected) throw conflict();
    let at = now.toISOString();
    if (current?.updatedAt && at <= current.updatedAt) at = new Date(Date.parse(current.updatedAt) + 1).toISOString();
    const saved = { rules, reminders, bonus, updatedAt: at, updatedBy: { tag: user.tag, name: user.name } };
    // Conditional write: only replaces the version the client loaded.
    const r = current
        ? await db.prepare("UPDATE meta SET value = ? WHERE key = 'clan_rules' AND json_extract(value, '$.updatedAt') = ?").bind(JSON.stringify(saved), current.updatedAt).run()
        : await db.prepare("INSERT INTO meta (key, value) VALUES ('clan_rules', ?) ON CONFLICT (key) DO NOTHING").bind(JSON.stringify(saved)).run();
    if ((r?.meta?.changes ?? 0) !== 1) throw conflict();
    return saved;
}

/** PUT /api/rules/webhook: body { url } (null removes it). The URL is never returned. */
export async function putWebhook(env, req, user, now = new Date()) {
    const body = await readJson(req);
    if (!isObj(body)) throw bad('Send { url }.');
    await assertSettled(env.DB, user, now);
    if (body.url == null || body.url === '') {
        await env.DB.prepare("DELETE FROM meta WHERE key = 'discord_webhook'").run();
    } else {
        const url = String(body.url).trim();
        if (!WEBHOOK_RE.test(url)) throw bad('That isn\'t a Discord webhook link. In Discord: channel settings, Integrations, Webhooks, New Webhook, Copy Webhook URL.');
        await setMeta(env.DB, 'discord_webhook', { url, by: { tag: user.tag, name: user.name }, at: now.getTime() });
    }
    const hook = await webhookUrl(env);
    return hook ? { set: true, source: hook.source } : { set: false };
}

/** POST /api/rules/webhook/test: posts a short test message (at most once a minute). */
export async function testWebhook(env, req, user, now = Date.now()) {
    const hook = await webhookUrl(env);
    if (!hook) throw bad('Add a Discord webhook first.');
    const last = await getMeta(env.DB, 'discord_webhook_test');
    if (last && now - last < 60_000) throw new HttpError(429, 'A test was sent less than a minute ago.');
    await setMeta(env.DB, 'discord_webhook_test', now);
    await sendDiscord(hook.url, { content: `Test from the clan stats site, sent by ${user.name}. War reminders will be posted here.`, allowed_mentions: { parse: [] } });
    return { sent: true };
}

/** POST /api/rules/actions: body { key, status } where status is 'done', 'skip' or null (undo). */
export async function putAction(env, req, user, now = Date.now()) {
    const body = await readJson(req);
    const key = String(body?.key ?? '');
    if (!/^[a-z0-9-]{1,32}\|#[0-9A-Z]{3,15}\|[\w:.-]{1,60}$/.test(key)) throw bad('Unknown item.');
    if (body.status !== null && body.status !== 'done' && body.status !== 'skip') throw bad('status must be "done", "skip" or null.');
    if (body.status === null) await env.DB.prepare('DELETE FROM rule_actions WHERE key = ?').bind(key).run();
    else {
        await env.DB.prepare('INSERT OR REPLACE INTO rule_actions (key, status, by, at) VALUES (?, ?, ?, ?)')
            .bind(key, body.status, JSON.stringify({ tag: user.tag, name: user.name }), now).run();
    }
    return { key, status: body.status, by: { tag: user.tag, name: user.name }, at: now };
}

async function sendDiscord(url, payload) {
    let res;
    try {
        res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS) });
    } catch (e) {
        throw new HttpError(502, `Couldn't reach Discord (${e?.name === 'TimeoutError' ? 'timed out' : 'network error'}).`);
    }
    if (!res.ok) {
        // Never echo the response: it can quote the webhook.
        throw new HttpError(502, res.status === 404 || res.status === 401 ? 'Discord says this webhook no longer exists. Paste a new one.' : `Discord refused the message (${res.status}).`);
    }
}

/* ---------------- reminders (cron) ---------------- */

async function battleWars(db, includeCwl) {
    const { results } = await db.prepare(`SELECT id, kind, end_time, data FROM wars WHERE ours = 1 AND state = 'inWar'${includeCwl ? '' : " AND kind = 'regular'"}`).all();
    return results;
}

/** The reminder hours that are due now for this war (time left at or under it, within SEND_WINDOW). */
function dueHours(endMs, hours, now) {
    const left = endMs - now;
    return hours.filter(h => left > 0 && left <= h * 3600_000 && left > h * 3600_000 - SEND_WINDOW);
}

/** True when a reminder is due within the next 10 minutes (the cron refreshes the war first). */
export async function remindersDue(db, now = Date.now()) {
    const config = await getMeta(db, 'clan_rules');
    const rem = config?.reminders;
    if (!rem?.enabled || !rem.hours?.length) return false;
    for (const w of await battleWars(db, rem.includeCwl)) {
        const end = parseCocDate(w.end_time)?.getTime();
        if (!end) continue;
        if (rem.hours.some(h => { const at = end - h * 3600_000; return now >= at - 10 * 60_000 && now <= at + SEND_WINDOW; })) return true;
    }
    return false;
}

const fmtLeft = (ms) => {
    const m = Math.max(0, Math.round(ms / 60_000));
    return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
};

/** The reminder text for one war; mentions linked members when `mention`. */
export function reminderMessage(war, endMs, now, discordIds, mention) {
    const apm = war.attacksPerMember || (war.kind === 'cwl' ? 1 : 2);
    const owing = (war.clan.members || [])
        .map(m => ({ m, left: Math.max(0, apm - (m.attacks || []).length) }))
        .filter(x => x.left > 0)
        .sort((a, b) => a.m.mapPosition - b.m.mapPosition);
    if (!owing.length) return null;
    const total = owing.reduce((s, x) => s + x.left, 0);
    const users = [];
    const lines = owing.map(({ m, left }) => {
        const id = mention ? discordIds.get(m.tag) : null;
        if (id) users.push(id);
        return `• #${m.mapPosition} ${m.name}${left === apm && apm > 1 ? ' (no attacks yet)' : left > 1 ? ` (${left} left)` : ''}${id ? ` <@${id}>` : ''}`;
    });
    const what = war.kind === 'cwl' ? `CWL round ${war.round ?? ''}`.trim() : 'War';
    let content = `**${what} vs ${war.opponent?.name || 'opponent'} ends in ${fmtLeft(endMs - now)}**: ${total} attack${total === 1 ? '' : 's'} left.\n`;
    for (const line of lines) {
        if (content.length + line.length + 1 > 1900) { content += `…and ${lines.length - lines.indexOf(line)} more`; break; }
        content += `${line}\n`;
    }
    // Only the listed users are pinged; nothing in a name can ping @everyone or a role.
    return { content: content.trim(), allowed_mentions: { parse: [], users: users.slice(0, 100) } };
}

/** Sends the reminders that are due. Returns a short log line, or null when nothing was due. */
export async function sendReminders(env, now = Date.now()) {
    const db = env.DB;
    const config = await getMeta(db, 'clan_rules');
    const rem = config?.reminders;
    if (!rem?.enabled || !rem.hours?.length) return null;
    const wars = await battleWars(db, rem.includeCwl);
    const due = [];
    for (const w of wars) {
        const end = parseCocDate(w.end_time)?.getTime();
        if (!end) continue;
        // Only the smallest due threshold: a war that was first seen late gets one reminder, not three.
        const h = dueHours(end, rem.hours, now).sort((a, b) => a - b)[0];
        if (h != null) due.push({ w, end, h });
    }
    if (!due.length) return null;
    const hook = await webhookUrl(env);
    if (!hook) return 'reminder due but no Discord webhook';
    const ids = new Map((await db.prepare('SELECT tag, discord_id FROM discord_links').all()).results.map(r => [r.tag, r.discord_id]));
    const sent = [];
    for (const { w, end, h } of due) {
        // Claim the send first: a second cron run in the same window finds the row and skips.
        const claim = await db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING')
            .bind(`reminder:${w.id}:${h}`, JSON.stringify(now)).run();
        if ((claim?.meta?.changes ?? 0) !== 1) continue;
        const war = JSON.parse(w.data);
        const msg = reminderMessage({ ...war, kind: w.kind }, end, now, ids, rem.mention);
        if (!msg) { sent.push(`${w.id} ${h}h: everyone attacked`); continue; }
        try { await sendDiscord(hook.url, msg); sent.push(`${w.id} ${h}h`); }
        catch (e) { sent.push(`${w.id} ${h}h failed: ${e.message}`); }
    }
    // Claims older than a week are no longer needed.
    await db.prepare("DELETE FROM meta WHERE key LIKE 'reminder:%' AND CAST(value AS INTEGER) < ?").bind(now - 7 * 86400_000).run();
    return sent.join('; ') || null;
}
