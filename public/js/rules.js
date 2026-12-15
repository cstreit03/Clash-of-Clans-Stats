/**
 * Clan rules (pure functions, no DOM): the conditions a rule can check, and which
 * current members a set of rules flags right now. The Worker (worker/rules.js)
 * validates and stores the rules; this decides who "needs action".
 *
 * Each flagged item has a key ruleId|tag|period, so a leader's Done / Skip
 * sticks to that one war, CWL season or Clan Games, and the next one asks again.
 */
import { store, members } from './store.js';
import { warPhase, roleNames, fmtSeason, fmtDay, parseCoc } from './util.js';
import { activityReport, lastRaidMissed } from './activity.js';

export const METRICS = {
    games_at_least: { label: 'Clan Games points at least', phrase: 'Clan Games points of at least', unit: 'points', hint: 'In the last Clan Games that finished.' },
    games_below: { label: 'Clan Games points below', phrase: 'Clan Games points below', unit: 'points', hint: 'In the last Clan Games that finished. "Below 1" means they didn\'t take part.' },
    war_missed: { label: 'Missed war attacks, at least', phrase: 'missed war attacks of at least', unit: 'attacks', hint: 'In the last regular war that finished.' },
    cwl_missed: { label: 'Missed CWL attacks, at least', phrase: 'missed CWL attacks of at least', unit: 'attacks', hint: 'In the latest CWL season, rounds that finished.' },
    inactive_days: { label: 'Inactive for at least', phrase: 'no activity seen for at least', unit: 'days', hint: 'Days since they last donated, attacked, raided or gained XP (see the Performance page).' },
    raid_missed: { label: 'Unused raid attacks, at least', phrase: 'unused raid attacks of at least', unit: 'attacks', hint: 'In the last Raid Weekend that finished. Skipping it entirely counts as 6.' }
};
export const ACTIONS = { promote: 'Promote', demote: 'Demote', kick: 'Kick', warn: 'Warn' };
export const RULE_ROLES = ['member', 'admin', 'coLeader'];
export const REMINDER_HOURS = [12, 8, 4, 2, 1, 0.5];
export const hoursLabel = (h) => h < 1 ? `${Math.round(h * 60)}m` : `${h}h`;

/** "Clan Games points at least 4,000 → Promote (Members)" */
export function ruleSentence(r) {
    const m = METRICS[r.metric];
    const roles = r.appliesTo.map(x => `${roleNames[x]}s`).join(', ');
    return `${ACTIONS[r.action]} ${roles} with ${m ? m.phrase : r.metric} ${Number(r.value).toLocaleString()}${r.metric === 'inactive_days' ? ' days' : ''}`;
}

/** Points per member in the latest Clan Games that finished: { season, points: Map(tag -> { points, late }) } */
function lastGames() {
    const s = (store.games?.seasons || []).find(x => x.end);
    if (!s) return null;
    const start = Date.parse(s.start);
    const points = new Map(s.players.map(p => [p.tag, { points: p.value - p.startValue, late: Date.parse(p.startAt) > start + 6 * 3600_000 }]));
    return { season: s.season, points };
}

/** Missed attacks per member in the latest regular war that ended. */
function lastWar() {
    const war = store.wars.filter(w => w.kind !== 'cwl' && warPhase(w) === 'ended').sort((a, b) => (b.endTime || '').localeCompare(a.endTime || ''))[0];
    if (!war) return null;
    const apm = war.attacksPerMember || 2;
    return { war, missed: new Map(war.clan.members.map(m => [m.tag, Math.max(0, apm - (m.attacks || []).length)])) };
}

/** Missed attacks per member over the latest CWL season's finished rounds. */
function lastCwl() {
    const season = store.cwl?.[0];
    if (!season) return null;
    const missed = new Map();
    const ended = season.wars.filter(w => w.ours && warPhase(w) === 'ended');
    if (!ended.length) return null;
    for (const w of ended) for (const m of w.clan.members || []) {
        const n = Math.max(0, (w.attacksPerMember || 1) - (m.attacks || []).length);
        missed.set(m.tag, (missed.get(m.tag) || 0) + n);
    }
    return { season: season.season, rounds: ended.length, missed };
}

/**
 * Current members each enabled rule flags: [{ key, rule, member, reason, period }].
 * Players who joined part-way through Clan Games aren't flagged for too few points.
 */
export function needsAction(rules) {
    const games = lastGames(), war = lastWar(), cwl = lastCwl();
    const uses = (k) => rules.some(r => r.enabled && r.metric === k);
    const activity = uses('inactive_days') ? new Map(activityReport(90).map(r => [r.member.tag, r])) : null;
    const raid = uses('raid_missed') ? lastRaidMissed() : null;
    const out = [];
    for (const rule of rules.filter(r => r.enabled)) {
        for (const m of members()) {
            if (!rule.appliesTo.includes(m.role)) continue;
            let reason = null, period = null;
            if (rule.metric === 'games_at_least' || rule.metric === 'games_below') {
                const g = games?.points.get(m.tag);
                if (!g) continue;
                period = `games:${games.season}`;
                if (rule.metric === 'games_at_least' && g.points >= rule.value) reason = `${g.points.toLocaleString()} Clan Games points (${fmtSeason(games.season)})`;
                if (rule.metric === 'games_below' && g.points < rule.value && !g.late) reason = g.points ? `Only ${g.points.toLocaleString()} Clan Games points (${fmtSeason(games.season)})` : `No Clan Games points (${fmtSeason(games.season)})`;
            } else if (rule.metric === 'war_missed') {
                const n = war?.missed.get(m.tag);
                if (n == null) continue;
                period = war.war.id;
                if (n >= rule.value && n > 0) reason = `Missed ${n} attack${n === 1 ? '' : 's'} in the war vs ${war.war.opponent.name}`;
            } else if (rule.metric === 'cwl_missed') {
                const n = cwl?.missed.get(m.tag);
                if (n == null) continue;
                period = `cwl:${cwl.season}`;
                if (n >= rule.value && n > 0) reason = `Missed ${n} CWL attack${n === 1 ? '' : 's'} (${fmtSeason(cwl.season)})`;
            } else if (rule.metric === 'inactive_days') {
                const a = activity?.get(m.tag);
                if (!a) continue;
                // Never seen active: count the days we've been watching them instead.
                const n = a.daysSince ?? a.trackedDays;
                // The period is their last active day, so a Done/Skip holds until they're active again.
                period = `inactive:${a.lastActive || 'never'}`;
                if (n >= Math.max(1, rule.value)) reason = a.lastActive ? `No activity seen for ${n} days` : `No activity seen in ${n} days of tracking`;
            } else if (rule.metric === 'raid_missed') {
                const n = raid?.missed.get(m.tag);
                if (n == null) continue;
                period = `raid:${raid.raid.startTime}`;
                const skipped = !(raid.raid.members || []).find(x => x.tag === m.tag)?.attacks;
                const when = `the Raid Weekend of ${fmtDay(parseCoc(raid.raid.startTime))}`;
                if (n >= rule.value && n > 0) reason = skipped ? `Skipped ${when}` : `Left ${n} raid attack${n === 1 ? '' : 's'} unused (${when.slice(4)})`;
            }
            if (reason) out.push({ key: `${rule.id}|${m.tag}|${period}`, rule, member: m, reason, period });
        }
    }
    return out;
}

/** A new rule id that isn't taken yet. */
export function newRuleId(rules, metric, action) {
    const base = `${action}-${metric.split('_')[0]}`.slice(0, 26);
    for (let i = 1; ; i++) { const id = i === 1 ? base : `${base}-${i}`; if (!rules.some(r => r.id === id)) return id; }
}
