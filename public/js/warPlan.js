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

/**
 * "Shift" helper: members at map position `from` and below (not opted out)
 * take the enemy bases in order, starting `by` places away: up toward #1
 * when `by` is positive, down when it's negative. With #3 and #6 opted out,
 * shifting from #4 up 1 gives #4 → #3, #5 → #4, #7 → #5, #8 → #6…; shifting
 * from #4 down 1 gives #4 → #5, #5 → #6… Their old bases are freed first,
 * and bases kept by members above `from` are skipped. Members who run out of
 * bases are left without one, and leftover bases stay free to give out.
 */
export function shiftOwners(war, optedOut, owners, from = 1, by = 1) {
    const out = new Set(optedOut);
    const next = new Map(owners);
    const moving = byPos(war.clan.members).filter(m => m.mapPosition >= from && !out.has(m.tag));
    const moved = new Set(moving.map(m => m.tag));
    for (const [b, a] of next) if (moved.has(a)) next.set(b, null);
    const bases = byPos(war.opponent.members);
    let i = bases.findIndex(e => e.mapPosition >= Math.max(1, from - by));
    for (const m of moving) {
        while (i >= 0 && i < bases.length && next.get(bases[i].tag)) i++;
        if (i < 0 || i >= bases.length) break;
        next.set(bases[i++].tag, m.tag);
    }
    return next;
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
    const parts = [plan.strategy === 'custom' ? 'Custom targets' : 'Mirror',
        plan.optedOut.length ? `${plan.optedOut.length} opted out` : 'nobody opted out'];
    if (moved && plan.strategy === 'mirror') parts.push(`${moved} base${moved === 1 ? '' : 's'} reassigned`);
    if (none) parts.push(`${none} base${none === 1 ? '' : 's'} unassigned`);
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

        const ownerHits = all.filter(x => x.attackerTag === ownerTag && x.defenderTag === a.defenderTag && x.order < a.order);
        if (ownerHits.length) {
            const best = Math.max(...ownerHits.map(x => x.stars));
            if (best === 3) return { verdict: 'violation', reason: `Base #${base.mapPosition} belonged to ${name(owner)}, who had already three-starred it. The ${ord(nth)} attack should have gone on ${nth === 1 ? ownText : 'another base that needed it'}.` };
            if (nth === 1 && rules.cleanupSecondAttackOnly) return { verdict: 'violation', reason: `Clean-up of base #${base.mapPosition} (${name(owner)} got ${best} star${best === 1 ? '' : 's'}) with a first attack; the first attack must go on ${ownText}.` };
            return { verdict: 'cleanup', reason: `Clean-up: ${name(owner)}, assigned to base #${base.mapPosition}, had already hit it for ${best} star${best === 1 ? '' : 's'}.` };
        }

        // The base's assigned attacker hadn't hit it yet: only allowed once it is open to anyone.
        const whose = owner ? `Base #${base.mapPosition} belonged to ${name(owner)}, who hadn't attacked it yet` : `Base #${base.mapPosition} had no assigned attacker in the plan`;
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
            attacks: (m.attacks || []).length, onTarget: count('onTarget'), allowed: count('open', 'cleanup'),
            violations: count('violation'), unclear: count('unclear'), missed: count('missed'), optedOutAttacks: count('optedOut')
        };
    });
    return { owners, targets, rows, members, hasTimeline, ended };
}
