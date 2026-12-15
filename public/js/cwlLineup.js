/**
 * CWL lineup planner (pure functions, no DOM): who should play a CWL round.
 *
 * Every player gets a skill: the stars they'd expect against a base of their own
 * Town Hall, from their war and CWL attacks before the round (each attack is
 * adjusted for the Town Hall gap with the war predictor's matchup model, then
 * pulled toward the league average so a couple of attacks don't decide it).
 * Opponents get the same from their attacks this season (on us and in their
 * other CWL wars), plus a defence rating from the stars their bases gave up.
 *
 * The planner pairs our line-up with theirs by rank (both sorted strongest
 * first, the way CWL maps line up) and picks the players with the most
 * expected stars, keeping anyone locked in, leaving out anyone resting, and
 * bringing in players who need the round to reach the minimum rounds.
 */
import { matchupSkill, starDist } from './predict.js';
import { warPhase } from './util.js';

const LEAGUE = 2.2;          // stars an average CWL attacker gets on their own Town Hall
const SHRINK = 4;            // pseudo-attacks at the league average
const DEF_WEIGHT = 0.5;      // how much a base's record of giving up stars moves the estimate
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** Stars adjusted to an equal-Town-Hall attack. d = attacker TH - defender TH. */
const neutral = (stars, d) => stars - (matchupSkill(LEAGUE, d) - LEAGUE);

/** Adds attacks from one side of a war into `acc` (tag -> { sum, n, stars }) for attackers and `def` for defenders. */
function addSide(acc, def, attackers, defenders) {
    const th = new Map((defenders || []).map(m => [m.tag, m.townhallLevel]));
    for (const m of attackers || []) {
        for (const a of m.attacks || []) {
            const dTh = th.get(a.defenderTag);
            if (dTh == null) continue;
            const adj = neutral(a.stars, m.townhallLevel - dTh);
            const p = acc.get(m.tag) || { sum: 0, n: 0, stars: 0 };
            p.sum += adj; p.n++; p.stars += a.stars;
            acc.set(m.tag, p);
            if (def) {
                // A base that gives up more than expected is weaker: positive = easier.
                const q = def.get(a.defenderTag) || { sum: 0, n: 0 };
                q.sum += adj - LEAGUE; q.n++;
                def.set(a.defenderTag, q);
            }
        }
    }
}

const skillOf = (p) => p ? clamp((LEAGUE * SHRINK + p.sum) / (SHRINK + p.n), 0.3, 3) : LEAGUE;
const easeOf = (q) => q ? clamp(q.sum / (SHRINK + q.n), -1, 1) : 0;

/**
 * The round to plan: the season's next round (the earliest of ours not yet ended), or
 * the last one when the season is over.
 */
export function defaultRound(season) {
    const ours = season.wars.filter(w => w.ours).sort((a, b) => a.round - b.round);
    const total = (season.group.rounds || []).length || 7;
    const open = ours.find(w => warPhase(w) !== 'ended');
    if (open) return open.round;
    return Math.min(total, (ours.at(-1)?.round || 0) + 1) || 1;
}

/**
 * Plans round `round` of `season`.
 * opts: { allWars, ourTag, ourMembers (current clan members, fallback roster), teamSize,
 *         opponentTag (when the round's war isn't known yet), locked, resting (Sets of tags), minRounds }
 */
export function planLineup(season, round, opts) {
    const { allWars, ourTag, ourMembers = [], locked = new Set(), resting = new Set(), minRounds = 0 } = opts;
    const total = (season.group.rounds || []).length || 7;
    const ourWars = season.wars.filter(w => w.ours).sort((a, b) => a.round - b.round);
    const target = ourWars.find(w => w.round === round) || null;
    const before = ourWars.filter(w => w.round < round);
    const cutoff = target?.preparationStartTime || target?.startTime || null;

    // Our skills: every regular war and earlier CWL round before this round.
    const ours = new Map();
    for (const w of allWars) {
        if (w.kind === 'cwl' && !(w.season === season.season && w.round < round) && !(w.season < season.season)) continue;
        if (cutoff && w.startTime >= cutoff) continue;
        if (warPhase(w) === 'preparation') continue;
        addSide(ours, null, w.clan.members, w.opponent.members);
    }

    // Opponents: their attacks this season before this round, and how their bases held up.
    const theirs = new Map(), ease = new Map();
    for (const w of season.wars) {
        if (w.round >= round || !w.clan?.members) continue;
        if (w.ours) { addSide(theirs, null, w.opponent.members, w.clan.members); addSide(new Map(), ease, w.clan.members, w.opponent.members); }
        else { addSide(theirs, ease, w.clan.members, w.opponent.members); addSide(theirs, ease, w.opponent.members, w.clan.members); }
    }

    // Their line-up: the round's war when it is known, otherwise their strongest roster players.
    const oppTag = target?.opponent.tag || opts.opponentTag;
    const oppClan = (season.group.clans || []).find(c => c.tag === oppTag) || null;
    const teamSize = target?.teamSize || opts.teamSize || 15;
    let enemy;
    if (target?.opponent.members?.length) {
        enemy = [...target.opponent.members].sort((a, b) => a.mapPosition - b.mapPosition)
            .map(m => ({ tag: m.tag, name: m.name, th: m.townhallLevel }));
    } else {
        enemy = (oppClan?.members || []).map(m => ({ tag: m.tag, name: m.name, th: m.townHallLevel }))
            .sort((a, b) => b.th - a.th || skillOf(theirs.get(b.tag)) - skillOf(theirs.get(a.tag))).slice(0, teamSize);
    }
    enemy = enemy.map((e, i) => ({ ...e, pos: i + 1, skill: skillOf(theirs.get(e.tag)), attacks: theirs.get(e.tag)?.n || 0, ease: easeOf(ease.get(e.tag)) }));

    // Our candidates: the CWL roster, else the clan.
    const roster = (season.group.clans || []).find(c => c.tag === ourTag)?.members?.length
        ? season.group.clans.find(c => c.tag === ourTag).members
        : ourMembers;
    const played = new Map();
    for (const w of before) for (const m of w.clan.members || []) played.set(m.tag, (played.get(m.tag) || 0) + 1);
    const left = total - round + 1;     // rounds left, this one included
    const cands = roster.map(m => {
        const p = ours.get(m.tag);
        const n = played.get(m.tag) || 0;
        return { tag: m.tag, name: m.name, th: m.townHallLevel ?? m.townhallLevel, skill: skillOf(p), attacks: p?.n || 0, played: n,
            needs: minRounds > 0 && n < minRounds && minRounds - n >= left };
    });

    const pair = (team) => {
        const sorted = [...team].sort((a, b) => b.th - a.th || b.skill - a.skill);
        return sorted.map((c, i) => {
            const e = enemy[i];
            const mu = e ? matchupSkill(clamp(c.skill + e.ease * DEF_WEIGHT, 0.3, 3), c.th - e.th) : null;
            const back = e ? matchupSkill(e.skill, e.th - c.th) : null;
            return { ...c, pos: i + 1, enemy: e || null, mu, p3: mu == null ? null : starDist(mu)[3], back };
        });
    };
    const score = (rows) => rows.reduce((s, r) => s + (r.mu ?? 0) - (r.back ?? 0) * 0.5, 0);

    const size = Math.min(teamSize, cands.length);
    const must = cands.filter(c => !resting.has(c.tag) && (locked.has(c.tag) || c.needs));
    const free = cands.filter(c => !resting.has(c.tag) && !must.includes(c))
        .sort((a, b) => b.th - a.th || b.skill - a.skill);
    let team = [...must.slice(0, size), ...free.slice(0, Math.max(0, size - must.length))];
    let bench = free.filter(c => !team.includes(c));
    // Swap one player at a time while it raises the expected stars (net of what their attacker gets back).
    let best = score(pair(team));
    for (let guard = 0; guard < 50; guard++) {
        let move = null;
        for (const out of team) {
            if (must.includes(out)) continue;
            for (const inn of bench) {
                const s = score(pair(team.map(t => t === out ? inn : t)));
                if (s > best + 1e-6 && (!move || s > move.s)) move = { out, inn, s };
            }
        }
        if (!move) break;
        team = team.map(t => t === move.out ? move.inn : t);
        bench = [...bench.filter(b => b !== move.inn), move.out];
        best = move.s;
    }

    const lineup = pair(team).map(r => ({ ...r, why: locked.has(r.tag) ? 'locked' : r.needs ? 'rounds' : 'best' }));
    const benchRows = [...bench, ...cands.filter(c => resting.has(c.tag))]
        .map(c => ({ ...c, why: resting.has(c.tag) ? 'resting' : 'fewer stars' }))
        .sort((a, b) => b.th - a.th || b.skill - a.skill);
    const actual = target && warPhase(target) !== 'preparation' ? new Set((target.clan.members || []).map(m => m.tag)) : null;
    return {
        round, target, opponent: oppClan || target?.opponent || null, teamSize, enemy, lineup, bench: benchRows, actual,
        projected: { ours: lineup.reduce((s, r) => s + (r.mu ?? 0), 0), theirs: lineup.reduce((s, r) => s + (r.back ?? 0), 0) },
        overflow: must.length > size
    };
}

/** Season so far: our and opponents' average stars per attack, and our record. */
export function seasonForm(season, round) {
    let our = 0, ourN = 0, opp = 0, oppN = 0, win = 0, loss = 0;
    for (const w of season.wars.filter(x => x.ours && x.round < round && warPhase(x) === 'ended')) {
        for (const m of w.clan.members || []) for (const a of m.attacks || []) { our += a.stars; ourN++; }
        for (const m of w.opponent.members || []) for (const a of m.attacks || []) { opp += a.stars; oppN++; }
        const r = w.clan.stars - w.opponent.stars || w.clan.destructionPercentage - w.opponent.destructionPercentage;
        if (r > 0) win++; else if (r < 0) loss++;
    }
    return { our: ourN ? our / ourN : null, opp: oppN ? opp / oppN : null, win, loss, played: win + loss };
}
