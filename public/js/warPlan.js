/**
 * War plans and rule checks for regular wars (pure functions, no DOM).
 *
 * A plan says who attacks which enemy base:
 * - strategy 'mirror': each line-up member's target is the enemy base at the same map position
 * - optedOut: members sitting the war out; their mirror base has nobody until it is reassigned
 * - assignments: { attackerTag: [enemyTag] } bases given to someone explicitly. With 'mirror'
 *   they replace the mirror attacker of those bases; with 'custom' they are the whole plan.
 * Each enemy base has at most one assigned attacker; a member may have several bases.
 *
 * Rules checked per attack (2 attacks per member):
 * - the first attack must be on your own base
 * - a base with no assigned attacker (opted out, or never given to anyone) is free for anyone, any time
 * - anyone may hit a base its assigned attacker hasn't attacked once `openHoursLeft` or fewer hours are left
 * - an attack may clean up a base its assigned attacker already hit without three-starring it
 *   (second attacks only, when `cleanupSecondAttackOnly`)
 * - anything else is a violation
 * The API gives attacks an order but no time, so timing comes from the war's hourly
 * timeline ({ at, order }); without one, time-dependent cases are reported as unknown.
 */
import { parseCoc } from './util.js';

export const DEFAULT_RULES = { openHoursLeft: 8, cleanupSecondAttackOnly: true };

const HOUR = 3600_000;
export const byPos = (list) => [...list].sort((a, b) => a.mapPosition - b.mapPosition);

/** Plans apply to regular wars with two attacks per member. */
export const planApplies = (war) => war.kind !== 'cwl' && (war.attacksPerMember || 2) === 2;

/** A stored plan (or none) with the clan's default rules filled in. */
/** Stored rules may hold anything: hours become a number in 0-24, the clean-up flag a boolean. */
function cleanRules(r) {
    const hours = r.openHoursLeft == null || r.openHoursLeft === '' ? NaN : Number(r.openHoursLeft);
    return {
        ...r,
        openHoursLeft: Number.isFinite(hours) ? Math.min(24, Math.max(0, hours)) : DEFAULT_RULES.openHoursLeft,
        cleanupSecondAttackOnly: r.cleanupSecondAttackOnly === true || r.cleanupSecondAttackOnly === 'true'
    };
}

export function effectivePlan(stored, defaults) {
    return {
        strategy: stored?.strategy === 'custom' ? 'custom' : 'mirror',
        optedOut: [...(stored?.optedOut || [])],
        assignments: Object.fromEntries(Object.entries(stored?.assignments || {}).map(([k, v]) => [k, [...v]])),
        // The clan always plays by the same rules, so stored or default rule settings are ignored.
        rules: cleanRules({ ...DEFAULT_RULES }),
        saved: !!stored,
        updatedAt: stored?.updatedAt || null
    };
}

/** Enemy base tag -> our member at the same map position (null when opted out or missing). */
export function mirrorOwners(war, optedOut = []) {
    const out = new Set(optedOut);
    const ours = new Map(war.clan.members.map(m => [m.mapPosition, m]));
    return new Map(byPos(war.opponent.members).map(e => {
        const m = ours.get(e.mapPosition);
        return [e.tag, m && !out.has(m.tag) ? m.tag : null];
    }));
}

/** The plan as enemy base tag -> assigned attacker tag (or null), in map order. */
export function baseOwners(war, plan) {
    const owners = plan.strategy === 'custom'
        ? new Map(byPos(war.opponent.members).map(e => [e.tag, null]))
        : mirrorOwners(war, plan.optedOut);
    const out = new Set(plan.optedOut);
    for (const [attacker, bases] of Object.entries(plan.assignments || {})) {
        if (out.has(attacker)) continue;
        for (const b of bases) if (owners.has(b)) owners.set(b, attacker);
    }
    return owners;
}

/** Attacker tag -> [enemy base tags] from baseOwners(). */
export function targetsByAttacker(owners) {
    const map = new Map();
    for (const [base, attacker] of owners) if (attacker) map.set(attacker, [...(map.get(attacker) || []), base]);
    return map;
}

/** The smallest `assignments` that give these owners under the plan's strategy. */
export function ownersToAssignments(war, plan, owners) {
    const start = plan.strategy === 'custom' ? new Map() : mirrorOwners(war, plan.optedOut);
    const out = {};
    for (const [base, attacker] of owners) if (attacker && start.get(base) !== attacker) (out[attacker] ??= []).push(base);
    return out;
}

/** Most bases one member can be given: one per attack. */
export const MAX_TARGETS = 2;

/*
 * Bulk edits on a selection of our members. Each returns { owners, missed }:
 * the new base owners, and the selected members left without a target
 * because the base they'd move to has someone who isn't selected.
 * Opted-out members are never moved. Selected members' bases are freed
 * first, so the selection moves together.
 */
function freeSelected(war, owners, selected, optedOut) {
    const out = new Set(optedOut);
    const picked = byPos(war.clan.members).filter(m => selected.has(m.tag) && !out.has(m.tag));
    const tags = new Set(picked.map(m => m.tag));
    const next = new Map(owners);
    const before = new Map(picked.map(m => [m.tag, []]));
    for (const [b, a] of next) if (tags.has(a)) { before.get(a).push(b); next.set(b, null); }
    return { picked, next, before };
}

/** Each selected member's targets move `by` bases: up toward #1 when positive, down when negative. */
export function moveSelected(war, owners, selected, optedOut, by) {
    const { picked, next, before } = freeSelected(war, owners, selected, optedOut);
    const pos = new Map(war.opponent.members.map(e => [e.tag, e.mapPosition]));
    const at = new Map(war.opponent.members.map(e => [e.mapPosition, e.tag]));
    const missed = [];
    for (const m of picked) {
        // A member without a target moves from their mirror position.
        const from = before.get(m.tag).length ? before.get(m.tag) : [at.get(m.mapPosition)].filter(Boolean);
        let got = 0;
        for (const b of from) {
            const to = at.get(pos.get(b) - by);
            if (to && !next.get(to)) { next.set(to, m.tag); got++; }
        }
        if (!got) missed.push(m.tag);
    }
    return { owners: next, missed };
}

/**
 * The clan's opt-out rule: each member drops one base for every opted-out member below them, so
 * members below the last opt-out keep their mirror and the top bases are left for second attacks.
 * (#22 and #23 out of 25: #24 and #25 hit mirrors, #1-#21 drop two, enemy #1 and #2 are free.)
 */
export function dropForOptOuts(war, optedOut) {
    const out = new Set(optedOut);
    const at = new Map(war.opponent.members.map(e => [e.mapPosition, e.tag]));
    const outPos = war.clan.members.filter(m => out.has(m.tag)).map(m => m.mapPosition);
    const owners = new Map(byPos(war.opponent.members).map(e => [e.tag, null]));
    for (const m of war.clan.members) {
        if (out.has(m.tag)) continue;
        const drop = outPos.filter(p => p > m.mapPosition).length;
        const b = at.get(m.mapPosition + drop);
        if (b) owners.set(b, m.tag);
    }
    return owners;
}

/** True when two owner maps give every base to the same member. */
export const sameOwners = (a, b) => a.size === b.size && [...a].every(([k, v]) => (b.get(k) || null) === (v || null));

/** The selected members go back to their mirror base (if nobody else has it). */
export function mirrorSelected(war, owners, selected, optedOut) {
    const { picked, next } = freeSelected(war, owners, selected, optedOut);
    const at = new Map(war.opponent.members.map(e => [e.mapPosition, e.tag]));
    const missed = [];
    for (const m of picked) {
        const b = at.get(m.mapPosition);
        if (b && !next.get(b)) next.set(b, m.tag); else missed.push(m.tag);
    }
    return { owners: next, missed };
}

/**
 * How to store these owners: as mirror plus changes when every mirror base
 * still has someone, otherwise as a custom plan listing every target.
 */
export function planFromOwners(war, optedOut, owners) {
    const mirror = mirrorOwners(war, optedOut);
    const coversMirror = [...mirror].every(([b, a]) => !a || owners.get(b));
    const strategy = coversMirror ? 'mirror' : 'custom';
    return { strategy, assignments: ownersToAssignments(war, { strategy, optedOut }, owners) };
}

/** One-line description: "Mirror · 2 opted out · 3 bases moved · open with ≤8 h left · …". */
export function planSummary(war, plan) {
    const owners = baseOwners(war, plan);
    const plain = mirrorOwners(war, []);
    const moved = [...owners].filter(([b, a]) => a && a !== plain.get(b)).length;
    const none = [...owners.values()].filter(a => !a).length;
    const dropped = plan.optedOut.length > 0 && sameOwners(owners, dropForOptOuts(war, plan.optedOut));
    const parts = [dropped ? 'Opt-out drop' : plan.strategy === 'custom' ? 'Custom targets' : 'Mirror',
        plan.optedOut.length ? `${plan.optedOut.length} opted out` : 'nobody opted out'];
    if (moved && plan.strategy === 'mirror') parts.push(`${moved} base${moved === 1 ? '' : 's'} reassigned`);
    if (none) parts.push(dropped ? `top ${none} base${none === 1 ? '' : 's'} for second attacks` : `${none} base${none === 1 ? '' : 's'} unassigned`);
    return parts.join(' · ');
}

/**
 * When the attack with this order happened, from the hourly timeline: after the
 * last snapshot with a lower order and no later than the first one that includes it.
 * Returns { from, to } in ms, or null when the war has no timeline.
 */
export function attackWindow(war, order) {
    const tl = war.timeline || [];
    if (!tl.length) return null;
    let from = parseCoc(war.startTime).getTime(), to = parseCoc(war.endTime).getTime();
    for (const s of tl) {
        const t = Date.parse(s.at);
        if (s.order < order) from = Math.max(from, t);
        else { to = Math.min(to, t); break; }
    }
    return { from, to: Math.max(from, to) };
}

export const VERDICTS = {
    onTarget: { label: 'On target', tone: 'win' },
    open: { label: 'Allowed: open base', tone: 'prep' },
    free: { label: 'Allowed: free base', tone: 'prep' },
    cleanup: { label: 'Allowed: clean-up', tone: 'prep' },
    violation: { label: 'Violation', tone: 'loss' },
    unclear: { label: "Can't tell", tone: 'warn' },
    optedOut: { label: 'Opted out, attacked', tone: 'warn' },
    missed: { label: 'Missed attack', tone: 'loss' }
};

const ord = (n) => n === 1 ? 'first' : n === 2 ? 'second' : `#${n}`;
const hrs = (x) => Math.max(0, x).toFixed(x < 10 ? 1 : 0).replace(/\.0$/, '');

/**
 * Checks every attack of our clan in `war` against `plan` (from effectivePlan).
 * Returns { owners, targets, rows, members, hasTimeline, ended }:
 * rows: one per attack (plus one per missed attack once the war is over) with
 * { verdict, reason }; members: per-member counts in map order.
 */
export function classifyWar(war, plan, { now = Date.now() } = {}) {
    const rules = plan.rules;
    const owners = baseOwners(war, plan);
    const targets = targetsByAttacker(owners);
    const out = new Set(plan.optedOut);
    const ours = new Map(war.clan.members.map(m => [m.tag, m]));
    const enemy = new Map(war.opponent.members.map(e => [e.tag, e]));
    const end = parseCoc(war.endTime).getTime();
    const openFrom = end - rules.openHoursLeft * HOUR;
    const ended = war.state === 'warEnded' || now >= end;
    const hasTimeline = !!war.timeline?.length;
    const apm = war.attacksPerMember || 2;
    const name = (m) => m ? `#${m.mapPosition} ${m.name}` : 'nobody';

    const all = war.clan.members.flatMap(m => (m.attacks || []).map(a => ({ ...a, attackerTag: m.tag }))).sort((a, b) => a.order - b.order);

    const judge = (a, m, nth, base, ownerTag) => {
        const owner = ours.get(ownerTag);
        const own = targets.get(m.tag) || [];
        const ownText = own.length ? `their own base (${own.map(t => `#${enemy.get(t)?.mapPosition}`).join(', ')})` : 'their own base (they had none in the plan)';
        if (out.has(m.tag)) return { verdict: 'optedOut', reason: 'Was opted out of this war but attacked anyway.' };
        if (ownerTag === m.tag) return { verdict: 'onTarget', reason: `${nth === 1 ? 'First attack' : 'Attack'} on their assigned base.` };
        if (!ownerTag) return { verdict: 'free', reason: `Base #${base.mapPosition} had no assigned attacker in the plan, so it was free for anyone.` };

        const ownerHits = all.filter(x => x.attackerTag === ownerTag && x.defenderTag === a.defenderTag && x.order < a.order);
        if (ownerHits.length) {
            const best = Math.max(...ownerHits.map(x => x.stars));
            if (best === 3) return { verdict: 'violation', reason: `Base #${base.mapPosition} belonged to ${name(owner)}, who had already three-starred it. The ${ord(nth)} attack should have gone on ${nth === 1 ? ownText : 'another base that needed it'}.` };
            if (nth === 1 && rules.cleanupSecondAttackOnly) return { verdict: 'violation', reason: `Clean-up of base #${base.mapPosition} (${name(owner)} got ${best} star${best === 1 ? '' : 's'}) with a first attack; the first attack must go on ${ownText}.` };
            return { verdict: 'cleanup', reason: `Clean-up: ${name(owner)}, assigned to base #${base.mapPosition}, had already hit it for ${best} star${best === 1 ? '' : 's'}.` };
        }

        // The base's assigned attacker hadn't hit it yet: only allowed once it is open to anyone.
        const whose = `Base #${base.mapPosition} belonged to ${name(owner)}, who hadn't attacked it yet`;
        const win = attackWindow(war, a.order);
        if (!win) return { verdict: 'unclear', reason: `Timing unknown: ${whose.charAt(0).toLowerCase()}${whose.slice(1)}, and it opens to anyone with ${rules.openHoursLeft} h left, but this war has no hourly snapshots to tell when the attack was made.` };
        const lo = hrs((end - win.to) / HOUR), hi = hrs((end - win.from) / HOUR);
        const left = `${lo === hi ? lo : `${lo}–${hi}`} h left`;
        if (win.from >= openFrom) return { verdict: 'open', reason: `${whose}; with ${left} the base was open to anyone (≤${rules.openHoursLeft} h).` };
        if (win.to < openFrom) return { verdict: 'violation', reason: `${whose}, and it only opens to anyone with ${rules.openHoursLeft} h left; this ${ord(nth)} attack was made with ${left}.${nth === 1 ? ` The first attack must go on ${ownText}.` : ''}` };
        return { verdict: 'unclear', reason: `Possibly early: ${whose.charAt(0).toLowerCase()}${whose.slice(1)}; the attack was made with ${left}, and the base opens to anyone at ${rules.openHoursLeft} h left.` };
    };

    const rows = all.map(a => {
        const m = ours.get(a.attackerTag);
        const nth = (m.attacks || []).filter(x => x.order <= a.order).length;
        const base = enemy.get(a.defenderTag) || { mapPosition: '?', name: 'Unknown', tag: a.defenderTag };
        const ownerTag = owners.get(a.defenderTag) ?? null;
        return { war, attacker: m, nth, base, owner: ours.get(ownerTag) || null, attack: a, ...judge(a, m, nth, base, ownerTag) };
    });

    if (ended) {
        for (const m of byPos(war.clan.members)) {
            if (out.has(m.tag)) continue;
            for (let nth = (m.attacks || []).length + 1; nth <= apm; nth++) {
                rows.push({ war, attacker: m, nth, base: null, owner: null, attack: null, verdict: 'missed',
                    reason: nth === 1 ? `Didn't attack at all (${apm} attacks missed).` : `Didn't use their ${ord(nth)} attack.` });
            }
        }
    }

    const members = byPos(war.clan.members).map(m => {
        const mine = rows.filter(r => r.attacker === m);
        const count = (...v) => mine.filter(r => v.includes(r.verdict)).length;
        return {
            tag: m.tag, name: m.name, th: m.townhallLevel, pos: m.mapPosition, optedOut: out.has(m.tag),
            targets: (targets.get(m.tag) || []).map(t => enemy.get(t)?.mapPosition),
            attacks: (m.attacks || []).length, onTarget: count('onTarget'), allowed: count('open', 'free', 'cleanup'),
            violations: count('violation'), unclear: count('unclear'), missed: count('missed'), optedOutAttacks: count('optedOut')
        };
    });
    return { owners, targets, rows, members, hasTimeline, ended };
}

/** "a", "a and b", "a, b, and c". */
const listText = (xs) => xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`;

/** "hit your mirror", "hit 2 down", "hit 1 up": a target `k` map positions below the attacker's own. */
export const offsetText = (k) => k === 0 ? 'hit your mirror' : `hit ${Math.abs(k)} ${k > 0 ? 'down' : 'up'}`;

/**
 * The plan as one paragraph to paste into the clan chat, e.g.
 * "Clan War plan: Ann takes enemy #22, Bo takes enemies #24 and #25. Everyone else, hit 2 down, then clean up following the pinned rules."
 * Members sharing the most common shift from their own position are "everyone else";
 * anyone else is named with their bases.
 */
export function planMessage(war, plan) {
    const owners = baseOwners(war, plan);
    const targets = targetsByAttacker(owners);
    const enemyPos = new Map(war.opponent.members.map(e => [e.tag, e.mapPosition]));
    const out = new Set(plan.optedOut);
    const ours = byPos(war.clan.members);
    const active = ours.filter(m => !out.has(m.tag));
    const posOf = (m) => (targets.get(m.tag) || []).map(t => enemyPos.get(t)).sort((a, b) => a - b);

    // The shift most members follow (ties: mirror first, then the smallest shift).
    const shifts = new Map();
    for (const m of active) {
        const p = posOf(m);
        if (p.length === 1) shifts.set(p[0] - m.mapPosition, (shifts.get(p[0] - m.mapPosition) || 0) + 1);
    }
    const [common] = [...shifts].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]) || b[0] - a[0])[0] || [0];
    const follows = (m) => { const p = posOf(m); return p.length === 1 && p[0] - m.mapPosition === common; };
    const followers = active.filter(follows);
    // A shared shift is only worth naming when at least two members follow it.
    const useCommon = followers.length >= 2 || (followers.length === active.length && followers.length > 0);

    const named = active.filter(m => !useCommon || !follows(m)).map(m => {
        const p = posOf(m);
        if (!p.length) return `${m.name} has no assigned base`;
        return `${m.name} takes ${p.length === 1 ? 'enemy' : 'enemies'} ${listText(p.map(x => `#${x}`))}`;
    });
    const sitting = ours.filter(m => out.has(m.tag)).map(m => m.name);
    const free = byPos(war.opponent.members).filter(e => !owners.get(e.tag)).map(e => `#${e.mapPosition}`);

    const parts = [];
    if (named.length) parts.push(`${listText(named)}.`);
    if (sitting.length) parts.push(`${listText(sitting)} ${sitting.length === 1 ? 'is' : 'are'} sitting this war out.`);
    if (free.length) parts.push(`${free.length === 1 ? 'Enemy' : 'Enemies'} ${listText(free)} ${free.length === 1 ? 'has' : 'have'} no assigned attacker, so anyone can hit ${free.length === 1 ? 'it' : 'them'}.`);
    if (useCommon) parts.push(`${named.length || sitting.length ? 'Everyone else' : 'Everyone'}, ${offsetText(common)}, then clean up following the pinned rules.`);
    else parts.push('Then clean up following the pinned rules.');
    return `Clan War plan: ${parts.join(' ')}`;
}
