/**
 * Member activity and participation (pure functions, no DOM): when each current
 * member was last on, and how much of the clan's war, CWL, Raid Weekend, Clan
 * Games and donating they did over a period.
 *
 * "Last active" is an estimate. The Clash API has no "last online", so it is
 * the last day the daily roster snapshot shows them doing something: donating,
 * receiving troops (they asked), gaining XP or a Builder Base battle (see
 * worker/api.js getActivity), or attacking in a war or a Raid Weekend.
 */
import { store, members } from './store.js';
import { warPhase, parseCoc } from './util.js';
import { addDays, daysBetween } from './stats.js';

export const PERIODS = [7, 30, 90];
export const INACTIVE_OPTIONS = [3, 5, 7, 14];
const RAID_ATTACKS = 6;                 // 5 attacks plus the bonus attack
const STRIP_MAX = 30;                   // days shown in each member's activity strip

const dayOf = (cocTime) => parseCoc(cocTime).toISOString().slice(0, 10);

/** The day the data runs to (the newest roster snapshot), so "today" matches the data. */
export function activityThrough() {
    return store.activity?.through || store.clan?.snapshotDate || new Date().toISOString().slice(0, 10);
}

/** Days a member attacked in our wars or Raid Weekends (wars and raids show activity too). */
function battleDays() {
    const days = new Map();
    const add = (tag, d) => { const s = days.get(tag) || new Set(); s.add(d); days.set(tag, s); };
    for (const w of store.wars || []) {
        if (warPhase(w) === 'preparation') continue;
        // Attacks carry no time; the war's battle day (or its end, once over) is close enough.
        const d = dayOf(warPhase(w) === 'ended' ? w.endTime : w.startTime);
        for (const m of w.clan.members || []) if ((m.attacks || []).length) add(m.tag, d);
    }
    for (const r of store.raids || []) {
        const d = dayOf(r.state === 'ended' ? r.endTime : r.startTime);
        for (const m of r.members || []) if (m.attacks) add(m.tag, d);
    }
    return days;
}

/**
 * One row per current member for the `days` before `through` (inclusive):
 * { member, lastActive, daysSince, activeDays, trackedDays, strip, donated, received,
 *   war: { used, avail, missed }, cwl: { used, avail, missed }, raids: { used, avail, skipped, weekends },
 *   games: { points, season, live } | null, flags: [{ key, label, tone }] }
 */
export function activityReport(days = 30, { inactiveAfter = 7, through = activityThrough() } = {}) {
    const start = addDays(through, -(days - 1));
    const act = store.activity?.players || {};
    const battles = battleDays();
    const joined = store.history?.joinedAt || {};
    const inWindow = (d) => d >= start && d <= through;

    // Wars and raids that ended in the window, newest last.
    const ended = (store.wars || []).filter(w => warPhase(w) === 'ended' && inWindow(dayOf(w.endTime)));
    const regular = ended.filter(w => w.kind !== 'cwl');
    const cwl = ended.filter(w => w.kind === 'cwl');
    const raids = (store.raids || []).filter(r => r.state === 'ended' && inWindow(dayOf(r.endTime)));
    // Clan Games: the season running now, or the last one that finished in the window.
    const games = (store.games?.seasons || []).find(s => !s.end || s.end.slice(0, 10) >= start) || null;

    const warStats = (list, tag) => {
        let used = 0, avail = 0;
        for (const w of list) {
            const m = (w.clan.members || []).find(x => x.tag === tag);
            if (!m) continue;
            const apm = w.attacksPerMember || (w.kind === 'cwl' ? 1 : 2);
            used += Math.min(apm, (m.attacks || []).length); avail += apm;
        }
        return { used, avail, missed: avail - used };
    };

    return members().map(m => {
        const a = act[m.tag];
        const snapDays = new Set((a?.days || []).map(d => d[0]));
        const all = new Set([...snapDays, ...(battles.get(m.tag) || [])]);
        const sorted = [...all].filter(d => d <= through).sort();
        const lastActive = sorted.at(-1) || null;
        // Tracked from the later of: the window start, the first snapshot of them, the day they joined.
        const since = [start, a?.first, joined[m.tag]?.beforeTracking ? null : joined[m.tag]?.date].filter(Boolean).sort().at(-1);
        const trackedDays = Math.max(1, daysBetween(since, through) + 1);
        const activeDays = sorted.filter(d => d >= since).length;
        const stripDays = Math.min(days, STRIP_MAX);
        const strip = Array.from({ length: stripDays }, (_, i) => {
            const d = addDays(through, -(stripDays - 1 - i));
            return d < since ? null : all.has(d);
        });
        let donated = 0, received = 0;
        for (const [d, , give, take] of a?.days || []) if (d >= since && d <= through) { donated += give; received += take; }

        // Raid Weekends: those they were in the clan for (joined before the weekend started).
        const joinDay = joined[m.tag]?.beforeTracking ? '' : joined[m.tag]?.date || '';
        let rUsed = 0, rAvail = 0, skipped = 0, weekends = 0;
        for (const r of raids) {
            const rm = (r.members || []).find(x => x.tag === m.tag);
            if (!rm && joinDay > dayOf(r.startTime)) continue;
            weekends++;
            const limit = rm ? (rm.attackLimit || 5) + (rm.bonusAttackLimit || 0) : RAID_ATTACKS;
            rUsed += rm?.attacks || 0; rAvail += limit;
            if (!rm?.attacks) skipped++;
        }

        let g = null;
        if (games) {
            const gp = games.players.find(p => p.tag === m.tag);
            if (gp) g = { points: gp.value - gp.startValue, season: games.season, live: !games.end, late: Date.parse(gp.startAt) > Date.parse(games.start) + 6 * 3600_000 };
        }

        const row = {
            member: m, lastActive, daysSince: lastActive ? daysBetween(lastActive, through) : null,
            activeDays, trackedDays, strip, donated, received,
            war: warStats(regular, m.tag), cwl: warStats(cwl, m.tag),
            raids: { used: rUsed, avail: rAvail, skipped, weekends }, games: g
        };
        row.flags = flagsFor(row, inactiveAfter);
        return row;
    });
}

/** What a leader may want to look at for this member. */
function flagsFor(r, inactiveAfter) {
    const f = [];
    if (r.daysSince == null || r.daysSince >= inactiveAfter) f.push({ key: 'inactive', label: r.daysSince == null ? 'No activity seen' : `Inactive ${r.daysSince}d`, tone: 'loss' });
    // Short labels: the columns next to them have the numbers.
    if (r.war.missed) f.push({ key: 'war', label: 'Missed war', tone: 'warn' });
    if (r.cwl.missed) f.push({ key: 'cwl', label: 'Missed CWL', tone: 'warn' });
    if (r.raids.skipped) f.push({ key: 'raids', label: 'Skipped raids', tone: 'warn' });
    if (r.games && !r.games.live && !r.games.late && r.games.points === 0) f.push({ key: 'games', label: 'No Clan Games', tone: 'warn' });
    if (r.received >= 300 && r.donated * 3 < r.received) f.push({ key: 'taker', label: 'Gets 3× given', tone: 'draw' });
    return f;
}

/** Unused attacks per member in the last Raid Weekend that ended (6 when they skipped it). */
export function lastRaidMissed() {
    const r = (store.raids || []).filter(x => x.state === 'ended').sort((a, b) => b.endTime.localeCompare(a.endTime))[0];
    if (!r) return null;
    const joined = store.history?.joinedAt || {};
    const missed = new Map();
    for (const m of members()) {
        const rm = (r.members || []).find(x => x.tag === m.tag);
        const joinDay = joined[m.tag]?.beforeTracking ? '' : joined[m.tag]?.date || '';
        if (!rm && joinDay > dayOf(r.startTime)) continue;
        const limit = rm ? (rm.attackLimit || 5) + (rm.bonusAttackLimit || 0) : RAID_ATTACKS;
        missed.set(m.tag, limit - (rm?.attacks || 0));
    }
    return { raid: r, missed };
}
