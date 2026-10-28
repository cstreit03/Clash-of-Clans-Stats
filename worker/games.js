/**
 * Clan Games. The API has no Clan Games endpoint, but each player's "Games
 * Champion" achievement counts every Clan Games point they have ever earned,
 * and it only moves while Clan Games run. So:
 * - every member is read every 6 hours all month (games_players keeps the
 *   latest reading); that reading is always a valid baseline
 * - the first time anyone's value goes up, a season starts: each member's
 *   baseline is their last reading from before it, so points earned before
 *   the rise was noticed still count
 * - while a season runs, members are read every 30 minutes
 * - once no value has changed for QUIET_END, the season has ended (its
 *   scores are the last readings, so the exact end time doesn't matter)
 * No calendar is assumed, so a moved or extended Clan Games is still tracked.
 *
 * Readings need one /players call per member, more than the hourly run can
 * add to its own calls (Workers allow 50 subrequests per invocation), so the
 * 5-minute cron reads a batch of due members at a time. A member with no
 * reading from before the season (joined during it, or a new deployment)
 * gets their first reading as baseline: start_at is then after the start.
 */
import { CocApi, encodeTag } from './coc.js';
import { setMeta, tryLease } from './store.js';

export const ACHIEVEMENT = 'Games Champion';
const H = 3600_000;
const REFRESH_IDLE = 6 * H;
const REFRESH_LIVE = 30 * 60_000;
const QUIET_END = 36 * H;
/** Players read per cron run (each is one subrequest). */
const BATCH = 20;
const PARALLEL = 5;

const iso = (t) => new Date(t).toISOString();
const seasonOf = (t) => iso(t).slice(0, 7);

/** The running season ({ season, started_at, last_change_at }) or null; ends it first if it has gone quiet. */
async function activeSeason(db, t) {
    const s = await db.prepare('SELECT season, started_at, last_change_at FROM clan_games_seasons WHERE ended_at IS NULL ORDER BY season DESC LIMIT 1').first();
    if (!s) return null;
    if (t - Date.parse(s.last_change_at) < QUIET_END) return s;
    await db.prepare('UPDATE clan_games_seasons SET ended_at = last_change_at WHERE season = ?').bind(s.season).run();
    return null;
}

/**
 * Reads the next batch of due members (5-minute cron). Members come from the
 * latest daily roster. Returns a short summary, or null when nothing was due.
 */
export async function refreshGames(env, now = new Date()) {
    const db = env.DB, t = now.getTime();
    let season = await activeSeason(db, t);
    const roster = (await db.prepare('SELECT tag FROM member_daily WHERE date = (SELECT MAX(date) FROM member_daily)').all()).results;
    if (!roster.length) return null;
    const prev = new Map((await db.prepare('SELECT tag, value, value_at FROM games_players').all()).results.map(r => [r.tag, r]));
    const every = season ? REFRESH_LIVE : REFRESH_IDLE;
    const due = roster.map(r => r.tag)
        .filter(tag => !prev.has(tag) || t - Date.parse(prev.get(tag).value_at) >= every)
        .sort((a, b) => (prev.get(a)?.value_at || '').localeCompare(prev.get(b)?.value_at || ''))
        .slice(0, BATCH);
    if (!due.length) return null;

    const lease = await tryLease(db, 'games_lease', 5 * 60_000);
    if (!lease) return 'skipped: another refresh is running';
    try {
        const api = new CocApi(env);
        const read = [];
        let failed = 0;
        for (let i = 0; i < due.length; i += PARALLEL) {
            const got = await Promise.allSettled(due.slice(i, i + PARALLEL).map(tag => api.get(`/players/${encodeTag(tag)}`)));
            for (const r of got) {
                const value = r.status === 'fulfilled' ? r.value?.achievements?.find(a => a.name === ACHIEVEMENT)?.value : undefined;
                if (Number.isFinite(value)) read.push({ p: r.value, value });
                else { failed++; if (r.status === 'rejected') console.error('games player', r.reason?.message); }
            }
        }
        if (!read.length) return `${failed} failed`;
        const at = iso(t);
        const rose = read.some(({ p, value }) => prev.has(p.tag) && value > prev.get(p.tag).value);
        const stmts = [];

        if (rose && !season) {
            // First points seen: a season starts (re-opened if this month's already ended, e.g. a lull over 36 h).
            season = { season: seasonOf(t), started_at: at, last_change_at: at };
            stmts.push(db.prepare(`INSERT INTO clan_games_seasons (season, started_at, last_change_at, ended_at) VALUES (?, ?, ?, NULL)
                ON CONFLICT (season) DO UPDATE SET last_change_at = excluded.last_change_at, ended_at = NULL`)
                .bind(season.season, at, at));
        } else if (rose) {
            stmts.push(db.prepare('UPDATE clan_games_seasons SET last_change_at = ? WHERE season = ?').bind(at, season.season));
        }

        for (const { p, value } of read) {
            stmts.push(db.prepare(`INSERT INTO games_players (tag, name, town_hall, value, value_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (tag) DO UPDATE SET name = excluded.name, town_hall = excluded.town_hall, value = excluded.value, value_at = excluded.value_at`)
                .bind(p.tag, p.name ?? null, p.townHallLevel ?? null, value, at));
            if (!season) continue;
            // Baseline: the reading from before the season (a member read during it already has a row).
            const before = prev.get(p.tag);
            stmts.push(db.prepare(`INSERT INTO clan_games (season, tag, name, town_hall, start_value, start_at, value, value_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (season, tag) DO UPDATE SET name = excluded.name, town_hall = excluded.town_hall,
                    value = excluded.value, value_at = excluded.value_at`)
                .bind(season.season, p.tag, p.name ?? null, p.townHallLevel ?? null,
                    before ? Math.min(before.value, value) : value, before ? before.value_at : at, value, at));
        }
        await db.batch(stmts);
        // Cached /api/clan-games responses are keyed by this.
        await setMeta(db, 'games_version', at);
        return `${season ? `${season.season} live` : 'idle'}: ${read.length} read${rose ? ', points rose' : ''}${failed ? `, ${failed} failed` : ''}`;
    } finally {
        await lease.release().catch(e => console.error('games lease release', e?.message));
    }
}

/** Seasons served by /api/clan-games. */
const SEASONS_SHOWN = 12;

/**
 * GET /api/clan-games: { seasons: [{ season, start, end, players }] }, newest
 * first. start: when the first points were seen; lastChange: the latest
 * points seen; end: lastChange once the season is over, null while it runs. Each player:
 * { tag, name, townHall, startValue, startAt, value, valueAt, inClan }.
 */
export async function getClanGames(db, now = new Date()) {
    const seasons = (await db.prepare('SELECT season, started_at, last_change_at, ended_at FROM clan_games_seasons ORDER BY season DESC LIMIT ?')
        .bind(SEASONS_SHOWN).all()).results;
    if (!seasons.length) return { seasons: [] };
    const { results } = await db.prepare(`SELECT season, tag, name, town_hall, start_value, start_at, value, value_at
        FROM clan_games WHERE season >= ?`).bind(seasons[seasons.length - 1].season).all();
    const inClan = new Set((await db.prepare('SELECT tag FROM member_daily WHERE date = (SELECT MAX(date) FROM member_daily)').all())
        .results.map(r => r.tag));
    // A season gone quiet is over even before the next refresh marks it ended.
    const endOf = (s) => s.ended_at ?? (now.getTime() - Date.parse(s.last_change_at) >= QUIET_END ? s.last_change_at : null);
    const bySeason = new Map(seasons.map(s => [s.season, { season: s.season, start: s.started_at, end: endOf(s), lastChange: s.last_change_at, players: [] }]));
    for (const r of results) {
        bySeason.get(r.season)?.players.push({
            tag: r.tag, name: r.name, townHall: r.town_hall, startValue: r.start_value, startAt: r.start_at,
            value: r.value, valueAt: r.value_at, inClan: inClan.has(r.tag)
        });
    }
    return { seasons: [...bySeason.values()] };
}
