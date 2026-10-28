/**
 * Clan Games. The API has no Clan Games endpoint, but each player's "Games
 * Champion" achievement counts every Clan Games point they have ever earned.
 * Its value can only move while the games run, so a reading taken any time
 * before they start is the baseline, and points = latest value - baseline.
 *
 * Readings need one /players call per member, more than the hourly run can
 * add to its own calls (Workers allow 50 subrequests per invocation), so the
 * 5-minute cron reads a batch of members at a time while the games are near:
 * - from BASELINE_LEAD before the start: one reading each (refreshed every 6 h)
 * - during the games: every 30 minutes
 * - after the end, until FINAL_LAG: one more reading each, taken after the end
 * A member first read after the start (joined during the games, or a new
 * deployment) has no true baseline: start_at says when their baseline was taken.
 */
import { CocApi, encodeTag } from './coc.js';
import { setMeta, tryLease } from './store.js';

export const ACHIEVEMENT = 'Games Champion';
/** Clan Games run from the 22nd, 08:00 UTC, to the 28th, 08:00 UTC, every month. */
const START_DAY = 22, END_DAY = 28, HOUR_UTC = 8;
const H = 3600_000;
const BASELINE_LEAD = 12 * H;
const FINAL_LAG = 2 * H;
const REFRESH_BEFORE = 6 * H;
const REFRESH_DURING = 30 * 60_000;
/** Players read per cron run (each is one subrequest). */
const BATCH = 20;
const PARALLEL = 5;

const iso = (t) => new Date(t).toISOString();

/**
 * The Clan Games that are running, about to start or just ended at `now`
 * (this month's until FINAL_LAG after they end, then next month's):
 * { season: 'YYYY-MM', start, end } with ISO times.
 */
export function gamesSchedule(now = new Date()) {
    const t = now.getTime();
    let y = now.getUTCFullYear(), m = now.getUTCMonth();
    if (t >= Date.UTC(y, m, END_DAY, HOUR_UTC) + FINAL_LAG) { m++; if (m > 11) { m = 0; y++; } }
    const start = Date.UTC(y, m, START_DAY, HOUR_UTC), end = Date.UTC(y, m, END_DAY, HOUR_UTC);
    return { season: `${y}-${String(m + 1).padStart(2, '0')}`, start: iso(start), end: iso(end) };
}

/** Whether members' achievements are being read at `now` (cheap check, no D1 or API call). */
export function gamesWindow(now = new Date()) {
    const g = gamesSchedule(now), t = now.getTime();
    return t >= Date.parse(g.start) - BASELINE_LEAD ? g : null;
}

/** When a member read at `valueAt` (ISO, or null if never) is due for another reading. */
function isDue(valueAt, g, t) {
    if (!valueAt) return true;
    const at = Date.parse(valueAt), start = Date.parse(g.start), end = Date.parse(g.end);
    if (t >= end) return at < end;
    if (t >= start) return at < start || t - at >= REFRESH_DURING;
    return t - at >= REFRESH_BEFORE;
}

/**
 * Reads the next batch of due members (5-minute cron, while gamesWindow is
 * open). Members come from the latest daily roster. Returns a short summary,
 * or null when there was nothing to do.
 */
export async function refreshGames(env, now = new Date()) {
    const g = gamesWindow(now);
    if (!g) return null;
    const db = env.DB, t = now.getTime();
    const roster = (await db.prepare('SELECT tag FROM member_daily WHERE date = (SELECT MAX(date) FROM member_daily)').all()).results;
    if (!roster.length) return null;
    const seen = new Map((await db.prepare('SELECT tag, value_at FROM clan_games WHERE season = ?').bind(g.season).all())
        .results.map(r => [r.tag, r.value_at]));
    const due = roster.map(r => r.tag)
        .filter(tag => isDue(seen.get(tag), g, t))
        .sort((a, b) => (seen.get(a) || '').localeCompare(seen.get(b) || ''))
        .slice(0, BATCH);
    if (!due.length) return null;

    const lease = await tryLease(db, 'games_lease', 5 * 60_000);
    if (!lease) return 'skipped: another refresh is running';
    try {
        const api = new CocApi(env);
        const players = [];
        let failed = 0;
        for (let i = 0; i < due.length; i += PARALLEL) {
            const got = await Promise.allSettled(due.slice(i, i + PARALLEL).map(tag => api.get(`/players/${encodeTag(tag)}`)));
            for (const r of got) {
                if (r.status === 'fulfilled' && r.value) players.push(r.value);
                else { failed++; if (r.status === 'rejected') console.error('games player', r.reason?.message); }
            }
        }
        const at = iso(t);
        const baseline = t < Date.parse(g.start);
        const stmts = players.flatMap(p => {
            const value = p.achievements?.find(a => a.name === ACHIEVEMENT)?.value;
            if (!Number.isFinite(value)) return [];
            // Before the start every reading is the baseline; after it only the first one is.
            return [db.prepare(`INSERT INTO clan_games (season, tag, name, town_hall, start_value, start_at, value, value_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (season, tag) DO UPDATE SET name = excluded.name, town_hall = excluded.town_hall,
                    value = excluded.value, value_at = excluded.value_at
                    ${baseline ? ', start_value = excluded.start_value, start_at = excluded.start_at' : ''}`)
                .bind(g.season, p.tag, p.name ?? null, p.townHallLevel ?? null, value, at, value, at)];
        });
        if (stmts.length) {
            await db.batch(stmts);
            // Cached /api/clan-games responses are keyed by this.
            await setMeta(db, 'games_version', at);
        }
        return `${g.season}: ${stmts.length} read${failed ? `, ${failed} failed` : ''}`;
    } finally {
        await lease.release().catch(e => console.error('games lease release', e?.message));
    }
}

/** Seasons served by /api/clan-games. */
const SEASONS_SHOWN = 12;

/**
 * GET /api/clan-games: { schedule, seasons: [{ season, start, end, players }] },
 * newest season first. `schedule` is the current or next Clan Games. Each
 * player: { tag, name, townHall, startValue, startAt, value, valueAt, inClan }.
 */
export async function getClanGames(db, now = new Date()) {
    const seasons = (await db.prepare('SELECT DISTINCT season FROM clan_games ORDER BY season DESC LIMIT ?').bind(SEASONS_SHOWN).all())
        .results.map(r => r.season);
    const out = { schedule: gamesSchedule(now), seasons: [] };
    if (!seasons.length) return out;
    const { results } = await db.prepare(`SELECT season, tag, name, town_hall, start_value, start_at, value, value_at
        FROM clan_games WHERE season >= ? ORDER BY season DESC`).bind(seasons[seasons.length - 1]).all();
    const inClan = new Set((await db.prepare('SELECT tag FROM member_daily WHERE date = (SELECT MAX(date) FROM member_daily)').all())
        .results.map(r => r.tag));
    const bySeason = new Map(seasons.map(s => {
        const [y, m] = s.split('-').map(Number);
        return [s, { season: s, start: iso(Date.UTC(y, m - 1, START_DAY, HOUR_UTC)), end: iso(Date.UTC(y, m - 1, END_DAY, HOUR_UTC)), players: [] }];
    }));
    for (const r of results) {
        bySeason.get(r.season)?.players.push({
            tag: r.tag, name: r.name, townHall: r.town_hall, startValue: r.start_value, startAt: r.start_at,
            value: r.value, valueAt: r.value_at, inClan: inClan.has(r.tag)
        });
    }
    out.seasons = [...bySeason.values()];
    return out;
}
