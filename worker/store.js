/**
 * D1 writes used by the collector, plus small meta helpers.
 */
import { normalizeWar, isoDay } from './coc.js';

const now = () => new Date().toISOString();

/** Saves the clan's state for `date`: clan counters + full roster rows. */
export async function storeClan(db, clan, date = isoDay()) {
    const members = clan.memberList || clan.members || [];
    const { memberList, ...clanOnly } = clan;
    const stmts = [
        db.prepare(`INSERT OR REPLACE INTO clan_daily
            (date, member_count, clan_level, clan_points, capital_points, war_wins, war_losses, war_ties, war_win_streak, data, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
            date, members.length, clan.clanLevel ?? null, clan.clanPoints ?? null, clan.clanCapitalPoints ?? null,
            clan.warWins ?? null, clan.warLosses ?? null, clan.warTies ?? null, clan.warWinStreak ?? null,
            JSON.stringify(clanOnly), now()),
        // Members who left earlier today must not linger in today's roster.
        db.prepare('DELETE FROM member_daily WHERE date = ?').bind(date)
    ];
    for (const m of members) {
        const { playerHouse, ...slim } = m;
        stmts.push(db.prepare(`INSERT INTO member_daily
            (date, tag, name, role, town_hall, exp_level, trophies, donations, donations_received, data)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
            date, m.tag, m.name, m.role, m.townHallLevel ?? null, m.expLevel ?? null, m.trophies ?? null,
            m.donations ?? null, m.donationsReceived ?? null, JSON.stringify(slim)));
    }
    await db.batch(stmts);
}

/**
 * Another clan's CWL war, cut down to the scores (for the standings) and a slim
 * line-up with each attack (for the lineup planner's read on opponents). Our own
 * wars are stored whole.
 */
export function trimCwlWar(war) {
    const side = (s) => s && {
        tag: s.tag, name: s.name, badgeUrls: s.badgeUrls, clanLevel: s.clanLevel,
        attacks: s.attacks, stars: s.stars, destructionPercentage: s.destructionPercentage,
        members: slimMembers(s.members, true)
    };
    const { clan, opponent, ...rest } = war;
    return { ...rest, clan: side(clan), opponent: side(opponent), trimmed: 2 };
}

/**
 * Each player's tag, name and Town Hall (plus, in wars, map position and attacks): what the CWL
 * lineup planner needs to size up opponents, without the rest of the API's member data.
 */
function slimMembers(list, inWar = false) {
    if (!Array.isArray(list)) return undefined;
    return list.map(m => inWar
        ? { tag: m.tag, name: m.name, townhallLevel: m.townhallLevel, mapPosition: m.mapPosition,
            attacks: (m.attacks || []).map(a => ({ defenderTag: a.defenderTag, stars: a.stars, destructionPercentage: a.destructionPercentage })) }
        : { tag: m.tag, name: m.name, townHallLevel: m.townHallLevel });
}

/** A CWL group with each clan's roster cut down to tag, name and Town Hall. */
export function trimCwlGroup(group) {
    return { ...group, clans: (group.clans || []).map(({ members, ...c }) => ({ ...c, members: slimMembers(members) })) };
}

/** Saves one war. `opts`: { kind, ours, season, round, warTag, clanTag } */
export async function storeWar(db, rawWar, opts = {}) {
    const kind = opts.kind || 'regular';
    let war = opts.clanTag ? normalizeWar(rawWar, opts.clanTag) : rawWar;
    if (kind === 'cwl' && opts.ours === false) war = trimCwlWar(war);
    const id = kind === 'cwl' ? `cwl_${opts.warTag.replace('#', '')}` : `war_${war.startTime}`;
    await db.prepare(`INSERT OR REPLACE INTO wars
        (id, kind, ours, season, round, state, start_time, end_time, data, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        id, kind, opts.ours === false ? 0 : 1, opts.season ?? null, opts.round ?? null,
        war.state, war.startTime, war.endTime, JSON.stringify(war), now()).run();
    return id;
}

export async function storeRaid(db, raid) {
    await db.prepare(`INSERT OR REPLACE INTO raids (start_time, end_time, state, data, updated_at)
        VALUES (?, ?, ?, ?, ?)`).bind(raid.startTime, raid.endTime, raid.state, JSON.stringify(raid), now()).run();
}

export async function setMeta(db, key, value) {
    await db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').bind(key, JSON.stringify(value)).run();
}

export async function getMeta(db, key) {
    const row = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
    return row ? JSON.parse(row.value) : null;
}

/**
 * Takes the lease `key` atomically: succeeds only when nobody holds it, or the
 * holder started more than `staleMs` ago (a run that was killed never
 * releases it). Resolves { release() } or null when someone else holds it.
 */
export async function tryLease(db, key, staleMs, at = Date.now()) {
    const value = JSON.stringify({ startedAt: new Date(at).toISOString(), id: crypto.randomUUID() });
    const r = await db.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value
        WHERE json_extract(meta.value, '$.startedAt') IS NULL OR json_extract(meta.value, '$.startedAt') < ?`)
        .bind(key, value, new Date(at - staleMs).toISOString()).run();
    if ((r?.meta?.changes ?? 0) !== 1) return null;
    return {
        // Only deletes our own lease, never one a later run took over.
        release: () => db.prepare('DELETE FROM meta WHERE key = ? AND value = ?').bind(key, value).run()
    };
}
