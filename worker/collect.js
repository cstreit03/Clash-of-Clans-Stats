/**
 * Data collection: runs on the hourly cron (and once on a brand-new database).
 * Each step is independent so one failing endpoint doesn't block the rest.
 * Between hourly runs, `warOnly` runs refresh just the wars around their
 * deadlines (see warDeadlineSoon), so a war's final attacks aren't lost.
 *
 * Runs never overlap: each one takes the `collect_lease` in meta first (see
 * tryLease) and skips when another run holds it, so the read-modify-write in
 * carryOver can't race.
 */
import { CocApi, encodeTag, parseCocDate, isoDay } from './coc.js';
import { storeClan, storeWar, storeRaid, setMeta, getMeta, tryLease, trimCwlWar, trimCwlGroup } from './store.js';
import { clanWarProfile } from './opponent.js';
import { invalidateRoleCache } from './auth.js';
import { rebuildHistory, publicReason } from './api.js';
import { freezeEndedWars } from './plans.js';
import { checkBlacklist } from './blacklist.js';

/** A run that was killed (never released its lease) blocks others for at most this long. */
export const COLLECT_LEASE_MS = 10 * 60_000;

export async function collect(env, { warOnly = false, bootstrap = false, manual = false } = {}) {
    const db = env.DB;
    const lease = await tryLease(db, 'collect_lease', COLLECT_LEASE_MS);
    if (!lease) return { skipped: 'another collection is running', steps: {} };
    try {
        return await run(env, { warOnly, bootstrap, manual });
    } finally {
        await lease.release().catch(e => console.error('lease release', e?.message));
    }
}

async function run(env, { warOnly, bootstrap, manual }) {
    const db = env.DB;
    const report = { startedAt: new Date().toISOString(), steps: {}, ...(warOnly ? { warOnly } : {}), ...(bootstrap ? { bootstrap } : {}), ...(manual ? { manual } : {}) };

    // Configuration problems are recorded too, so /api/status shows why nothing loads
    // (as a short, safe reason; the full message only goes to the Worker logs).
    let api;
    try {
        if (!env.CLAN_TAG || env.CLAN_TAG.includes('REPLACE')) throw new Error('CLAN_TAG is not set in wrangler.toml');
        api = new CocApi(env);
    } catch (e) {
        console.error('collect config', e.message);
        report.error = publicReason(e.message);
        report.finishedAt = new Date().toISOString();
        await setMeta(db, 'last_collect', report);
        return report;
    }
    const clanTag = env.CLAN_TAG;
    const tag = encodeTag(clanTag);

    const step = async (name, fn) => {
        try { report.steps[name] = (await fn()) ?? 'ok'; }
        catch (e) { report.steps[name] = `error: ${publicReason(e?.message)}`; console.error(name, e?.message); }
    };

    let clan = null;
    if (!warOnly) await step('clan', async () => {
        clan = await api.get(`/clans/${tag}`);
        if (!clan) throw new Error('clan not found');
        const day = isoDay();
        await storeClan(db, clan, day);
        // A demotion or departure seen here applies to signed-in users at once.
        await invalidateRoleCache(db, day);
        // Blacklisted players back in the clan open an alert on the leaders' bell.
        const opened = await checkBlacklist(db, clan.memberList || []).catch(e => { console.error('blacklist', e?.message); return 0; });
        if (opened) console.log('blacklist alerts', opened);
        return `${(clan.memberList || []).length} members`;
    });

    // One-off: older deployments stored other clans' CWL wars whole.
    if (!warOnly) await step('cwlTrim', () => trimStoredCwl(db));

    // CWL first, so the regular-war step can recognise a CWL war in /currentwar.
    await step('cwl', () => collectCwl(api, db, clanTag, tag));

    let warEnded = false;
    await step('currentWar', async () => {
        const war = await api.get(`/clans/${tag}/currentwar`);
        if (!war || war.state === 'notInWar') return 'not in war';
        const isCwl = await db.prepare("SELECT 1 FROM wars WHERE kind = 'cwl' AND ours = 1 AND start_time = ?")
            .bind(war.startTime).first();
        if (isCwl) return 'cwl war (stored by cwl step)';
        await carryOver(api, db, `war_${war.startTime}`, war, war.opponent?.tag);
        await storeWar(db, war, { kind: 'regular', clanTag });
        warEnded = war.state === 'warEnded';
        return war.state;
    });

    if (warOnly) {
        if (warEnded) await step('freezePlans', async () => `${await freezeEndedWars(db)} frozen`);
        report.finishedAt = new Date().toISOString();
        // Quick runs keep their own record so the dashboard's status reflects the full hourly run.
        await setMeta(db, 'last_war_refresh', report);
        await setMeta(db, 'data_version', report.finishedAt);
        return report;
    }

    await step('raids', async () => {
        const data = await api.get(`/clans/${tag}/capitalraidseasons?limit=2`);
        for (const raid of data?.items || []) await storeRaid(db, raid);
        return `${data?.items?.length || 0} weekends`;
    });

    if (clan?.isWarLogPublic) {
        await step('warlog', () => collectWarLog(api, db, tag));
    }

    // Wars that ended (seen live or finalised from the war log) keep the rules they were played under.
    await step('freezePlans', async () => `${await freezeEndedWars(db)} frozen`);
    await step('history', async () => { await rebuildHistory(db); });

    report.finishedAt = new Date().toISOString();
    await setMeta(db, 'last_collect', report);
    if (clan) await setMeta(db, 'last_success', report.finishedAt);
    // Last write: cached API responses are keyed by it, so they refresh only once everything is stored.
    await setMeta(db, 'data_version', report.finishedAt);
    return report;
}

/** Trims other clans' CWL wars and the groups' member lists stored before trimming existed (runs once). */
async function trimStoredCwl(db) {
    if (await getMeta(db, 'cwl_trimmed')) return 'done';
    const wars = (await db.prepare("SELECT id, data FROM wars WHERE kind = 'cwl' AND ours = 0").all()).results;
    const groups = (await db.prepare('SELECT season, data FROM cwl_groups').all()).results;
    const stmts = [];
    for (const w of wars) {
        const war = JSON.parse(w.data);
        if (!war.trimmed) stmts.push(db.prepare('UPDATE wars SET data = ? WHERE id = ?').bind(JSON.stringify(trimCwlWar(war)), w.id));
    }
    for (const g of groups) stmts.push(db.prepare('UPDATE cwl_groups SET data = ? WHERE season = ?').bind(JSON.stringify(trimCwlGroup(JSON.parse(g.data))), g.season));
    for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
    await setMeta(db, 'cwl_trimmed', true);
    return `${stmts.length} rows trimmed`;
}

/**
 * Whether one of our wars is near a deadline at `now`, worth a refresh
 * between hourly runs (the cron fires every 5 minutes; this check needs no
 * API call):
 * - its last 30 minutes and the 15 after it ends: /currentwar only shows a
 *   finished war until the next search starts, so this catches the final attacks
 * - the 10 minutes before targets open to anyone (the war plan's hours-left
 *   rule), so the violations report knows which attacks came before it
 */
export async function warDeadlineSoon(db, now = new Date()) {
    const { results } = await db.prepare(`SELECT w.end_time, p.data AS plan FROM wars w
        LEFT JOIN war_plans p ON p.war_id = w.id WHERE w.ours = 1 AND w.state IN ('preparation', 'inWar')`).all();
    if (!results.length) return false;
    const defaults = await db.prepare("SELECT value FROM meta WHERE key = 'war_plan_defaults'").first();
    const hoursOf = (json) => { try { return JSON.parse(json || 'null')?.rules?.openHoursLeft; } catch { return null; } };
    const MIN = 60_000, t = now.getTime();
    return results.some(r => {
        const end = parseCocDate(r.end_time)?.getTime();
        if (!end) return false;
        const open = end - Number(hoursOf(r.plan) ?? hoursOf(defaults?.value) ?? 8) * 3600_000;
        return (t >= end - 30 * MIN && t <= end + 15 * MIN) || (t >= open - 10 * MIN && t <= open);
    });
}

async function collectCwl(api, db, clanTag, tag) {
    const group = await api.get(`/clans/${tag}/currentwar/leaguegroup`, { nullOn: [404, 500] });
    if (!group || !group.season) return 'no active CWL';

    await db.prepare('INSERT OR REPLACE INTO cwl_groups (season, state, data, updated_at) VALUES (?, ?, ?, ?)')
        .bind(group.season, group.state, JSON.stringify(trimCwlGroup(group)), new Date().toISOString()).run();

    // Finished wars never change; only re-fetch wars that may still move.
    const { results } = await db.prepare('SELECT id, state FROM wars WHERE season = ?').bind(group.season).all();
    const done = new Set(results.filter(r => r.state === 'warEnded').map(r => r.id));

    let fetched = 0;
    for (const [i, round] of (group.rounds || []).entries()) {
        for (const warTag of round.warTags || []) {
            if (!warTag || warTag === '#0' || done.has(`cwl_${warTag.replace('#', '')}`)) continue;
            const war = await api.get(`/clanwarleagues/wars/${encodeTag(warTag)}`);
            if (!war || war.state === 'notInWar') continue;
            const ours = war.clan?.tag === clanTag || war.opponent?.tag === clanTag;
            if (ours) {
                const opponentTag = war.clan?.tag === clanTag ? war.opponent?.tag : war.clan?.tag;
                await carryOver(api, db, `cwl_${warTag.replace('#', '')}`, war, opponentTag);
            }
            await storeWar(db, { attacksPerMember: 1, ...war }, {
                kind: 'cwl', ours, season: group.season, round: i + 1, warTag, clanTag
            });
            fetched++;
        }
    }
    return `${group.season} ${group.state}, ${fetched} wars updated`;
}

/**
 * Stores the public war log and uses it to finalise regular wars whose last
 * snapshot was taken before the war ended (score/result only; attacks made in
 * the final minutes are not in the log).
 */
async function collectWarLog(api, db, tag) {
    const log = await api.get(`/clans/${tag}/warlog?limit=200`);
    const items = log?.items || [];
    if (items.length === 0) return 'empty';

    await db.batch(items.map(item => db.prepare('INSERT OR REPLACE INTO warlog (end_time, result, data) VALUES (?, ?, ?)')
        .bind(item.endTime, item.result || null, JSON.stringify(item))));

    const { results } = await db.prepare("SELECT id, data, end_time FROM wars WHERE kind = 'regular' AND state = 'inWar'").all();
    let finalised = 0;
    for (const row of results) {
        if (parseCocDate(row.end_time) > new Date()) continue;
        const war = JSON.parse(row.data);
        const entry = findLogEntry(items, war);
        if (!entry) continue;
        for (const side of ['clan', 'opponent']) {
            Object.assign(war[side], {
                stars: entry[side].stars,
                destructionPercentage: entry[side].destructionPercentage,
                attacks: entry[side].attacks ?? war[side].attacks
            });
        }
        war.state = 'warEnded';
        war.finalizedFromWarLog = true;
        await db.prepare("UPDATE wars SET state = 'warEnded', data = ? WHERE id = ?").bind(JSON.stringify(war), row.id).run();
        finalised++;
    }
    return `${items.length} entries, ${finalised} wars finalised`;
}

/**
 * Keeps what we add to a war across hourly updates (inputs for the win predictor):
 * - opponentProfile: the opponent's clan profile and war-log summary, fetched once per war
 * - timeline: one { at, order } entry per collection on battle day, where `order`
 *   is the newest attack made by then. It shows how far the war had got at each
 *   hour, so the predictor can replay the war against the clock and learn
 *   when attacks usually happen.
 */
async function carryOver(api, db, id, war, opponentTag) {
    const row = await db.prepare('SELECT data FROM wars WHERE id = ?').bind(id).first();
    const existing = row ? JSON.parse(row.data) : {};

    war.timeline = existing.timeline || [];
    if (war.state === 'inWar' || war.state === 'warEnded') {
        const order = Math.max(0, ...[war.clan, war.opponent].flatMap(side => (side?.members || []).flatMap(m => (m.attacks || []).map(a => a.order))));
        const last = war.timeline[war.timeline.length - 1];
        if (!last || last.order !== order) war.timeline.push({ at: new Date().toISOString(), order });
    }

    if (existing.opponentProfile) { war.opponentProfile = existing.opponentProfile; return; }
    if (!opponentTag || war.state === 'warEnded') return;
    try {
        war.opponentProfile = await clanWarProfile(api, opponentTag);
    } catch (e) {
        console.error('opponent profile', e);
    }
}

/**
 * The war log's end time can differ from the war's by a second, so match on
 * the opponent and an end time within an hour.
 */
export function findLogEntry(items, war) {
    const end = parseCocDate(war.endTime).getTime();
    return items.find(i => i.opponent?.tag === war.opponent?.tag
        && Math.abs(parseCocDate(i.endTime).getTime() - end) < 3600_000);
}
