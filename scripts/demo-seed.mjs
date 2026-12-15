/**
 * Demo data: fills the LOCAL D1 database with a made-up clan ("Seeded Clan"),
 * so the dashboard can be tried (and screenshotted) without a Clash of Clans
 * API key. Every clan, player and tag here is invented.
 *
 *   npm run demo        # seed the local database, then start `wrangler dev`
 *
 * Writes .wrangler/demo-seed.sql and applies it with
 * `wrangler d1 execute coc-stats --local`. It never touches a deployed database.
 *
 * Optional: DEMO_SESSION=<token> (43 characters of base64url) also signs in a demo
 * Leader for browsers that send the cookie `__Host-session=<token>`. Only used for
 * screenshots of the war plan and blacklist; it needs Discord sign-in configured in
 * `wrangler dev` (any snowflake-like ID and secret), and roles are cached for 5
 * minutes, so re-run it shortly before taking them.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { trimCwlWar } from '../worker/store.js';

/* ---------- deterministic randomness (it is a *seeded* clan, after all) ---------- */
let seed = 20261119;
const rand = () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const TAG_CHARS = '0289PYLQGRJCUV';
const usedTags = new Set();
const newTag = (len = 9) => {
    let t;
    do { t = '#' + Array.from({ length: len }, () => pick(TAG_CHARS)).join(''); } while (usedTags.has(t));
    usedTags.add(t);
    return t;
};

/* ---------- time ---------- */
const HOUR = 3600_000, DAY = 24 * HOUR;
const NOW = Date.now();
const coc = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '');
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => iso(ms).slice(0, 10);
const TODAY0 = Date.parse(`${day(NOW)}T00:00:00Z`);
const DAYS = 150;

/* ---------- badges: stock badge artwork from the game's asset CDN (no clan is identified by it) ---------- */
const BADGES = [
    'zSjznrBxOv7QSfw4pgGF17bc0uFDQ-zX0POfvYuR0iU', 'uE9XYHqdixNLFCGXh_W5H9mv_-Oe3JZGy01IxVY3nfo', 'rrA9NZKBgBcN7kDf1P8Y19f0LNBciE1T1yHj4IYF_F8',
    'mJclkJA_BiCrGlYiUwxcYW3rVvLzPXApxdeXqIL4SRI', 'fEeLngqqex4Q8wgOlaKI4E3q9cKyVn26DxY48Kdx0LY', 'MKphkSe09k50z08813znupXf2EEM0-FyOUuAW22DCnk',
    'L7pUOEcp239VXJ3T3LTI2dT3G6ePjKwtH1zxL8YH3sI', 'HMq0O5cVAL-i-IMGeth_YnqtyWqc_kKoKJBefnNpBEc', '8igLsY7rfmiXhdf5WtIc90P4xRhZebiIM7x-pdWG0WU',
    '-FuB20poXXGfmXucfPu53d2rB_Y5wQJ5fb7s7PpViMA', 'zz8zqsSGJ1CkiaOSpka6L1pQhWBxlRZL47PhMoFw6D0', 'zw06ANgEkg00FtiTGLArCxr89K5otH76MRCZp_KJ1OU',
    'zijn_xagjUXDhNlxlXZhwv6xQZAvqd-sD0o4_Uwi_HA', 'zSZ3abWEVbCmgwD7jkF1Y-ElTV3hFFNGcBk6zzdee5g', 'zI6AkOBDwVPiJWwWKzzOiYZwRpnVJ0fkCMFd2X3kqpc',
    'zAh2c6jXbsJTqwoNNQQt1a8oSWlflCvjWhUtEPh8ip4', 'ywfy26-vUfIIWQXmOTeYGx84gpfqLAXXteW7ooDFKtk', 'yvU_CkJn20FRLGEZaZY_A9gbPyAYZy3HJ1rv1RXbaGg',
    'yY5gJQfPAM90Y1RUcOiPp7ecSQQ5vEB6WwJpxEVTSyo', 'y8UOXWLs9dpvvdqO0hABQtV8iamQMIm1sr_nOyQtzHM', 'xe7auGrGtOqEoCZ03u786Hnx6OrTSg95Blm_qw6U9SM',
    'xJqHsFhtIakWBl2OV9hvBf3dwCu3FokuXNbGc9hohuU', 'x7DZBr86eolINqlW1u3R_jLRS0MeLz3oMAMhE5Y_uXY', 'wzO9NyM2A0s-dwj4WMdoM1ItAUeoDlwjx4n6s50DWF8',
    'wB-zozpuRZlIQqM7DyhD_sATNPoaI7NeQsuSuDyyiOw', 'vowXS9QDc_8W5_SvwI0iKaKtm4Q14vPUBJLrII_dPKU', 'utkEvC5eM9g-obV8qHWDTB_2kwn16WnIJ7LaHs1CA0o',
    'uhaWvboMiTMrYL-wELrIlsFM5_UGi2dNusb5MDImxVs', 'uXVej2TjvjrKeeDStyL-QHyERNuKDohFOuKUGIy1K24', 'uTmxGzEQgJVvn4yNWwoteQNaCn7LaEr3oMNxxZRwYIo',
    'uTUSYbxenLArvWGxOTo0ozbCwZtIJM_WPCffG0VMGns', 'uBOSIr9ZyqPTHCVMzXbZPYPc2TpHcLLfBpRKwKA4ij8', 'u4E58ygSudnfAsYlycPyRJWDdwUJEB0ELWs_o6Uo9YY',
    'u-ublBXwZlpr16QFdwXPtsCBSkwTXCTkOMYx0gg9cUY', 'ttZDNqstBS-vq7JpE-ZKaEjXzTXzxzsQAaWTpcH_Oms', 'ttRj2CdYboCJ7NSxlwXvBIXbLDM__qpYEwHVwQFl0-Y',
    'tkvSnLi3_Z7CXR7jYZWUWA4BMM51AqsYnkmtqQyBIoQ', 'sM5SiO_bYkTQlr-kDoDmq6riuo9wSqS4dhb44NpGTPg', 'sLVBgg0QSmf6FlAMV7lViP-3D8EFGI4c7k3wBNrMWuA',
    'qw0kHwhUKyxGvOQJlvvfBKYNa8xvlRhD4pKt6NO37h0'
];
let badgeN = 0;
const badge = (h = BADGES[badgeN++ % BADGES.length]) => Object.fromEntries([['small', 70], ['medium', 200], ['large', 512]]
    .map(([k, px]) => [k, `https://api-assets.clashofclans.com/badges/${px}/${h}.png`]));
const OUR_BADGE = badge();

/* ---------- the clan ---------- */
const CLAN_TAG = '#2PYQ8LUV0';
usedTags.add(CLAN_TAG);
const CLAN_NAME = 'Seeded Clan';

const NAMES = ['Acorn', 'Bramble', 'Clover', 'Sapling', 'Thistle', 'Fernwick', 'Mossy', 'Juniper', 'Willow', 'Hazel',
    'Rowan', 'Sorrel', 'Marigold', 'Barley', 'Pumpkin', 'Cedar', 'Saffron', 'Nettle', 'Sprout', 'Poppy',
    'Hemlock', 'Birch', 'Tansy', 'Yarrow', 'Linden', 'Aspen', 'Quince', 'Basil', 'Pepper', 'Kernel',
    'Chestnut', 'Bluebell', 'Wheatley', 'Pinecone', 'Dandelion', 'Larch', 'Rye', 'Millet', 'Sage', 'Holly',
    'Ivy', 'Maple', 'Oakley', 'Laurel', 'Alder', 'Bracken', 'Heather', 'Lupin', 'Primrose', 'Tamarind',
    'Fennel', 'Cypress', 'Elm', 'Briar', 'Daisy', 'Gorse', 'Hops', 'Lentil'];
const ROLES = ['leader', 'coLeader', 'coLeader', 'coLeader', 'coLeader', ...Array(11).fill('admin')];

const players = NAMES.map((name, i) => {
    const th = clamp(Math.round(17 - Math.abs(rand() + rand() - 1) * 9 - i * 0.04), 9, 17);
    return {
        tag: newTag(), name, th,
        role: ROLES[i] || 'member',
        exp: 120 + th * 12 + int(0, 40),
        trophies: 2000 + th * 220 + int(-400, 400),
        skill: clamp(0.55 + (th - 12) * 0.03 + (rand() - 0.5) * 0.35, 0.25, 0.95),
        diligence: clamp(0.8 + rand() * 0.25, 0.55, 1),
        giving: rand() < 0.2 ? int(80, 160) : int(5, 60),
        asking: int(20, 70),
        upgradeAt: rand() < 0.25 ? int(10, DAYS - 5) : null,
        join: 0, leave: null
    };
});
// 46 current members; some joined while tracked. The other 12 left at some point.
const CURRENT = 46;
players.forEach((p, i) => {
    if (i < CURRENT) { if (i >= 34) p.join = int(8, DAYS - 3); }
    else { p.join = rand() < 0.5 ? 0 : int(5, 60); p.leave = int(p.join + 6, DAYS - 2); p.role = 'member'; }
});
const isMember = (p, d) => d >= p.join && (p.leave == null || d < p.leave);
const thOn = (p, d) => p.upgradeAt != null && d < p.upgradeAt ? p.th - 1 : p.th;
const league = (t) => {
    const tiers = [[5000, 'Legend League', 29000022], [4600, 'Titan League I', 29000021], [4100, 'Titan League II', 29000020],
        [3800, 'Champion League I', 29000018], [3200, 'Champion League III', 29000016], [2800, 'Master League I', 29000015],
        [2400, 'Master League III', 29000013], [0, 'Crystal League I', 29000012]];
    const [, name, id] = tiers.find(([min]) => t >= min);
    return { id, name, iconUrls: {} };
};

/* ---------- SQL output ---------- */
const sql = [];
const q = (v) => v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
const insert = (table, row) => sql.push(`INSERT OR REPLACE INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(q).join(', ')});`);

/* ---------- daily rosters ---------- */
const donated = new Map(), received = new Map();
for (let d = 0; d <= DAYS; d++) {
    const t = TODAY0 - (DAYS - d) * DAY;
    const date = day(t);
    const seasonReset = new Date(t).getUTCDate() === 1;
    const list = players.filter(p => isMember(p, d));
    for (const p of list) {
        if (seasonReset || !donated.has(p.tag)) { donated.set(p.tag, 0); received.set(p.tag, 0); }
        // Players are on most days, some less often, and a few have been away for a while (the Activity page).
        p.activeRate ??= 0.5 + rand() * 0.5;
        p.awayFrom ??= rand() < 0.12 ? DAYS - int(4, 20) : Infinity;
        p.xp ??= p.exp - Math.round(DAYS / 12);
        p.bb ??= 1800 + p.th * 120;
        const on = d < p.awayFrom && rand() < p.activeRate;
        if (on) {
            donated.set(p.tag, donated.get(p.tag) + Math.max(0, Math.round(p.giving * (0.6 + rand() * 1.6))));
            received.set(p.tag, received.get(p.tag) + Math.max(0, Math.round(p.asking * (0.6 + rand() * 1.6))));
            if (rand() < 0.35) p.xp++;
            if (rand() < 0.4) p.bb += int(-30, 40);
        }
        p.base ??= p.trophies;
        p.trophies = clamp(Math.round(p.trophies + int(-45, 45) + (p.base - p.trophies) * 0.08), 1200, 5900);
    }
    const sorted = [...list].sort((a, b) => b.trophies - a.trophies);
    const members = sorted.map((p, i) => ({
        tag: p.tag, name: p.name, role: p.role, townHallLevel: thOn(p, d), expLevel: p.xp,
        league: league(p.trophies), leagueTier: league(p.trophies), trophies: p.trophies, builderBaseTrophies: p.bb,
        clanRank: i + 1, previousClanRank: i + 1, donations: donated.get(p.tag), donationsReceived: received.get(p.tag)
    }));
    for (const m of members) {
        insert('member_daily', { date, tag: m.tag, name: m.name, role: m.role, town_hall: m.townHallLevel, exp_level: m.expLevel,
            trophies: m.trophies, donations: m.donations, donations_received: m.donationsReceived, data: JSON.stringify(m) });
    }
    if (d === DAYS) players.forEach(p => { p.today = members.find(m => m.tag === p.tag); });
    const wins = 380 + Math.floor(d / 2.6);
    const clan = {
        tag: CLAN_TAG, name: CLAN_NAME, type: 'inviteOnly',
        description: 'Demo data for screenshots. Not a real clan: every name and number here is made up.',
        location: { id: 32000006, name: 'International', isCountry: false },
        isFamilyFriendly: true, badgeUrls: OUR_BADGE, clanLevel: d < 90 ? 23 : 24,
        clanPoints: 48000 + d * 9, clanBuilderBasePoints: 39000 + d * 5, clanCapitalPoints: 4100 + d * 3,
        capitalLeague: { id: 85000015, name: 'Master League I' }, requiredTrophies: 2600, warFrequency: 'always',
        warWinStreak: 4, warWins: wins, warTies: 9, warLosses: 96 + Math.floor(d / 9), isWarLogPublic: true,
        warLeague: { id: 48000015, name: 'Champion League I' }, members: members.length,
        labels: [{ id: 56000000, name: 'Clan Wars', iconUrls: {} }, { id: 56000004, name: 'Clan Capital', iconUrls: {} }],
        requiredBuilderBaseTrophies: 0, requiredTownhallLevel: 11,
        clanCapital: { capitalHallLevel: 10, districts: [] }, chatLanguage: { id: 75000000, name: 'English', languageCode: 'EN' }
    };
    insert('clan_daily', { date, member_count: members.length, clan_level: clan.clanLevel, clan_points: clan.clanPoints,
        capital_points: clan.clanCapitalPoints, war_wins: clan.warWins, war_losses: clan.warLosses, war_ties: clan.warTies,
        war_win_streak: clan.warWinStreak, data: JSON.stringify(clan), updated_at: iso(t + 23 * HOUR) });
}
const dayIndex = (ms) => DAYS - Math.round((TODAY0 - Date.parse(`${day(ms)}T00:00:00Z`)) / DAY);

/* ---------- wars ---------- */
const GREEK = ['Alpha', 'Bravo', 'Cobalt', 'Delta', 'Ember', 'Falcon', 'Garnet', 'Harbor', 'Indigo', 'Jasper', 'Kestrel', 'Lumen',
    'Meadow', 'Nimbus', 'Onyx', 'Pebble', 'Quartz', 'Raven', 'Summit', 'Thunder', 'Umber', 'Vortex', 'Wren', 'Xenon', 'Yonder', 'Zephyr'];
let rivalN = 0;
const newRival = () => ({ tag: newTag(), name: `Sample Rival ${GREEK[rivalN++ % GREEK.length]}`, level: int(14, 26), badgeUrls: badge(), strength: 0.45 + rand() * 0.4 });

/** A side's lineup: [{ tag, name, townhallLevel, mapPosition, skill }] */
function ourLineup(size, d) {
    const pool = players.filter(p => isMember(p, d)).sort((a, b) => thOn(b, d) - thOn(a, d) || b.skill - a.skill);
    // Players who have gone quiet (the Activity page) still sit in the line-up but don't attack.
    return pool.slice(0, size).map((p, i) => ({ tag: p.tag, name: p.name, townhallLevel: thOn(p, d), mapPosition: i + 1, skill: p.skill, diligence: d >= (p.awayFrom ?? Infinity) ? 0 : p.diligence }));
}
/** A CWL round's line-up: `size` of the clan's top `size + 5` players, a few of them rested each round. */
function cwlLineup(size, d) {
    const pool = ourLineup(size + 5, d);
    const rest = new Set();
    while (rest.size < 5) rest.add(pool[int(Math.floor(size / 2), pool.length - 1)].tag);
    return pool.filter(m => !rest.has(m.tag)).map((m, i) => ({ ...m, mapPosition: i + 1 }));
}
function rivalLineup(size, ours, strength) {
    return ours.map((m, i) => ({
        tag: newTag(), name: `Rival ${String(i + 1).padStart(2, '0')}`,
        townhallLevel: clamp(m.townhallLevel + (rand() < 0.25 ? int(-1, 1) : 0), 8, 17), mapPosition: i + 1,
        skill: clamp(strength + (rand() - 0.5) * 0.3, 0.2, 0.95), diligence: 0.75 + rand() * 0.25
    }));
}
/** One attack's result. */
function hit(att, def, ease = 0) {
    const gap = att.townhallLevel - def.townhallLevel;
    const p = clamp(att.skill + gap * 0.12 + ease, 0.03, 0.97);
    const r = rand();
    const stars = r < p * 0.75 ? 3 : r < p + 0.12 ? 2 : r < 0.97 ? 1 : 0;
    const pctOf = { 3: 100, 2: int(52, 99), 1: int(28, 75), 0: int(8, 48) }[stars];
    return { stars, destructionPercentage: pctOf, duration: int(95, 180) };
}
/**
 * Plays out a war. `upTo` (0..1): share of the attack window played (for a war in progress).
 * Returns { clan, opponent } sides with attacks, stars and destruction.
 */
function playWar(us, them, perMember, upTo = 1) {
    const events = [];
    const plan = (side, enemy) => side.forEach(m => {
        if (rand() > m.diligence) return;            // skipped the war
        for (let k = 0; k < perMember; k++) {
            if (k > 0 && rand() > m.diligence + 0.05) break;
            events.push({ t: rand() ** 0.8, side, enemy, m, k });
        }
    });
    plan(us, them); plan(them, us);
    events.sort((a, b) => a.t - b.t);
    const best = new Map();                          // defender tag -> best { stars, pct }
    let order = 0;
    for (const e of events) {
        if (e.t > upTo) break;
        // Mirror first, then the weakest open base.
        let target = e.k === 0 ? e.enemy[e.m.mapPosition - 1] : null;
        if (!target || (best.get(target.tag)?.stars ?? 0) === 3) {
            const open = e.enemy.filter(x => (best.get(x.tag)?.stars ?? 0) < 3);
            if (!open.length) continue;
            target = open.sort((a, b) => (best.get(a.tag)?.stars ?? 0) - (best.get(b.tag)?.stars ?? 0) || b.mapPosition - a.mapPosition)[0];
            if (rand() < 0.5) target = open[open.length - 1];
        }
        const r = hit(e.m, target, perMember === 1 ? 0.05 : 0);
        const attack = { attackerTag: e.m.tag, defenderTag: target.tag, ...r, order: ++order };
        (e.m.attacks ||= []).push(attack);
        target.opponentAttacks = (target.opponentAttacks || 0) + 1;
        const b = best.get(target.tag);
        if (!b || r.stars > b.stars || (r.stars === b.stars && r.destructionPercentage > b.destructionPercentage)) {
            best.set(target.tag, { stars: r.stars, destructionPercentage: r.destructionPercentage });
            target.bestOpponentAttack = attack;
        }
    }
    const side = (lineup, info) => {
        const enemyBest = lineup === us ? them : us;
        const stars = enemyBest.reduce((s, x) => s + (best.get(x.tag)?.stars ?? 0), 0);
        const destr = enemyBest.reduce((s, x) => s + (best.get(x.tag)?.destructionPercentage ?? 0), 0) / enemyBest.length;
        return {
            tag: info.tag, name: info.name, badgeUrls: info.badgeUrls, clanLevel: info.level,
            attacks: lineup.reduce((s, m) => s + (m.attacks?.length || 0), 0), stars, destructionPercentage: Math.round(destr * 100) / 100,
            members: lineup.map(({ skill, diligence, ...m }) => m)
        };
    };
    return { order, side };
}
const resultOf = (a, b) => a.stars !== b.stars ? (a.stars > b.stars ? 'win' : 'lose')
    : a.destructionPercentage !== b.destructionPercentage ? (a.destructionPercentage > b.destructionPercentage ? 'win' : 'lose') : 'tie';

const opponentProfile = (r, at) => {
    const n = 30, wins = Math.round(n * r.strength * 1.1);
    const starRates = Array.from({ length: n }, () => Math.round(clamp(r.strength + (rand() - 0.5) * 0.3, 0.3, 1) * 1000) / 1000);
    return {
        tag: r.tag, fetchedAt: iso(at), clanLevel: r.level, members: int(40, 50), warWins: int(150, 600), warLosses: int(60, 250),
        warTies: int(2, 20), warWinStreak: int(0, 6), warLeague: 'Champion League II', isWarLogPublic: true,
        recent: {
            wars: n, wins: Math.min(n, wins), losses: Math.max(0, n - wins - 1), ties: 1,
            starRate: starRates.reduce((s, x) => s + x, 0) / n, concededRate: 0.6, attackUsage: 0.88, neededUsage: 0.9,
            destruction: 82, starRates, avgTeamSize: 20
        }
    };
};

const warlog = [];
const regular = [];
// Regular wars every ~2.5 days over the last 70 days; then one in progress.
let end = NOW - 6 * HOUR - 70 * DAY;
while (true) {
    const battleStart = end + int(30, 40) * HOUR;
    const warEnd = battleStart + DAY;
    const inProgress = warEnd > NOW;
    if (inProgress && battleStart > NOW) break;
    end = warEnd;
    const size = pick([15, 20, 20, 25, 30]);
    const d = clamp(dayIndex(battleStart), 0, DAYS);
    const r = newRival();
    const us = ourLineup(size, d);
    const them = rivalLineup(size, us, r.strength);
    const upTo = inProgress ? clamp((NOW - battleStart) / DAY, 0, 1) : 1;
    const { order, side } = playWar(us, them, 2, upTo);
    const clan = side(us, { tag: CLAN_TAG, name: CLAN_NAME, level: 24, badgeUrls: OUR_BADGE });
    const opponent = side(them, r);
    const timeline = [];
    for (let t = battleStart + HOUR, k = 1; t <= Math.min(warEnd, NOW); t += HOUR, k++) {
        timeline.push({ at: iso(t), order: Math.round(order * Math.min(1, ((t - battleStart) / DAY / upTo) ** 1.4)) });
    }
    const war = {
        state: inProgress ? 'inWar' : 'warEnded', teamSize: size, attacksPerMember: 2, battleModifier: 'none',
        preparationStartTime: coc(battleStart - DAY), startTime: coc(battleStart), endTime: coc(warEnd),
        clan, opponent, timeline, opponentProfile: opponentProfile(r, battleStart - DAY)
    };
    regular.push(war);
    insert('wars', { id: `war_${war.startTime}`, kind: 'regular', ours: 1, season: null, round: null, state: war.state,
        start_time: war.startTime, end_time: war.endTime, data: JSON.stringify(war), updated_at: iso(Math.min(NOW, warEnd)) });
    if (!inProgress) warlog.push({ endTime: war.endTime, result: resultOf(clan, opponent), teamSize: size, attacksPerMember: 2, clan, opponent });
    if (inProgress) break;
}
// Older wars only in the public war log (before tracking started).
for (let k = 1, t = NOW - 72 * DAY; k <= 30; k++, t -= int(2, 4) * DAY) {
    const size = pick([15, 20, 25, 30]);
    const ourStars = int(Math.round(size * 1.9), size * 3), theirStars = clamp(ourStars + int(-14, 8), size, size * 3);
    const clan = { tag: CLAN_TAG, name: CLAN_NAME, badgeUrls: OUR_BADGE, clanLevel: 23, attacks: int(size * 1.6, size * 2), stars: ourStars, destructionPercentage: clamp(60 + ourStars / size * 13 + rand() * 4, 0, 100), expEarned: int(300, 900) };
    const r = newRival();
    const opponent = { tag: r.tag, name: r.name, badgeUrls: r.badgeUrls, clanLevel: r.level, stars: theirStars, destructionPercentage: clamp(60 + theirStars / size * 13 + rand() * 4, 0, 100) };
    warlog.push({ endTime: coc(t), result: resultOf(clan, opponent), teamSize: size, attacksPerMember: 2, clan, opponent });
}
const stripLog = ({ members, ...s }) => s;
for (const w of warlog) {
    const item = { ...w, clan: stripLog(w.clan), opponent: stripLog(w.opponent) };
    insert('warlog', { end_time: item.endTime, result: item.result, data: JSON.stringify(item) });
}

/* ---------- Clan War League (this month's league week, already over) ---------- */
{
    const month = day(NOW).slice(0, 7);
    const seasonStart = Date.parse(`${month}-01T08:00:00Z`) + (new Date(NOW).getUTCDate() > 12 ? 0 : -31 * DAY);
    const season = day(seasonStart).slice(0, 7);
    const ourInfo = { tag: CLAN_TAG, name: CLAN_NAME, level: 24, badgeUrls: OUR_BADGE };
    const clans = [ourInfo, ...Array.from({ length: 7 }, newRival)];
    const size = 15;
    const rounds = [];
    // Round robin (circle method).
    const idx = clans.map((_, i) => i);
    for (let r = 0; r < 7; r++) {
        const pairs = [];
        for (let i = 0; i < 4; i++) pairs.push([idx[i], idx[7 - i]]);
        idx.splice(1, 0, idx.pop());
        rounds.push(pairs);
    }
    const groupRounds = [];
    const rosters = new Map();
    rounds.forEach((pairs, ri) => {
        const prep = seasonStart + ri * DAY, start = prep + DAY, finish = start + DAY;
        const warTags = [];
        for (const [a, b] of pairs) {
            const warTag = newTag();
            warTags.push(warTag);
            const A = clans[a], B = clans[b];
            const d = clamp(dayIndex(start), 0, DAYS);
            const mk = (c, ref) => c === ourInfo ? cwlLineup(size, d) : rivalLineup(size, ref || ourLineup(size, d), c.strength);
            const la = mk(A), lb = mk(B, la);
            const { side } = playWar(la, lb, 1);
            const war = {
                state: 'warEnded', teamSize: size, attacksPerMember: 1, battleModifier: 'none',
                preparationStartTime: coc(prep), startTime: coc(start), endTime: coc(finish), warStartTime: coc(start),
                clan: side(la, A), opponent: side(lb, B)
            };
            const ours = a === 0 || b === 0;
            const id = `cwl_${warTag.slice(1)}`;
            for (const [c, l] of [[A, la], [B, lb]]) {
                const roster = rosters.get(c.tag) || new Map();
                for (const m of l) roster.set(m.tag, { tag: m.tag, name: m.name, townHallLevel: m.townhallLevel });
                rosters.set(c.tag, roster);
            }
            const stored = ours ? { ...war, timeline: [], opponentProfile: opponentProfile(B, prep) } : trimCwlWar(war);
            insert('wars', { id, kind: 'cwl', ours: ours ? 1 : 0, season, round: ri + 1, state: 'warEnded', start_time: war.startTime,
                end_time: war.endTime, data: JSON.stringify(stored), updated_at: iso(finish) });
        }
        groupRounds.push({ warTags });
    });
    const group = { state: 'ended', season, clans: clans.map(c => ({ tag: c.tag, name: c.name, clanLevel: c.level, badgeUrls: c.badgeUrls, members: c === ourInfo ? ourLineup(size + 5, clamp(dayIndex(seasonStart), 0, DAYS)).map(m => ({ tag: m.tag, name: m.name, townHallLevel: m.townhallLevel })) : [...(rosters.get(c.tag)?.values() || [])] })), rounds: groupRounds };
    insert('cwl_groups', { season, state: 'ended', data: JSON.stringify(group), updated_at: iso(seasonStart + 8 * DAY) });
}

/* ---------- Raid weekends (Fri 07:00 - Mon 07:00 UTC) ---------- */
{
    const DISTRICTS = ['Capital Peak', 'Barbarian Camp', 'Wizard Valley', 'Balloon Lagoon', 'Builder\'s Workshop', 'Dragon Cliffs', 'Golem Quarry', 'Skeleton Park', 'Goblin Mines'];
    let fri = TODAY0 + 7 * HOUR;
    while (new Date(fri).getUTCDay() !== 5 || fri > NOW) fri -= DAY;
    for (let w = 0; w < 10; w++, fri -= 7 * DAY) {
        const start = fri, finish = fri + 3 * DAY;
        const ongoing = finish > NOW;
        const d = clamp(dayIndex(start), 0, DAYS);
        const raiders = players.filter(p => isMember(p, d) && d < (p.awayFrom ?? Infinity) && rand() < 0.75 + 0.25 * (p.activeRate ?? 1));
        const members = raiders.map(p => {
            const bonus = rand() < 0.6 ? 1 : 0, attacks = ongoing ? int(0, 6) : (rand() < 0.8 ? 5 + bonus : int(2, 5));
            return { tag: p.tag, name: p.name, attacks, attackLimit: 5, bonusAttackLimit: bonus, capitalResourcesLooted: attacks * int(2600, 3900) };
        });
        const pool = members.flatMap(m => Array.from({ length: m.attacks }, () => m));
        const attackLog = [];
        while (pool.length) {
            const r = newRival();
            const districts = DISTRICTS.slice(0, int(6, 9)).map((name, id) => {
                const attacks = [];
                let dp = 0;
                while (dp < 100 && pool.length) {
                    const m = pool.splice(int(0, pool.length - 1), 1)[0];
                    const add = int(30, 100 - dp > 30 ? 100 - dp : 30);
                    dp = Math.min(100, dp + add);
                    attacks.push({ attacker: { tag: m.tag, name: m.name }, destructionPercent: dp, stars: dp === 100 ? 3 : dp >= 50 ? 2 : dp >= 25 ? 1 : 0 });
                }
                return { id: 70000000 + id, name, districtHallLevel: id === 0 ? 10 : 5, destructionPercent: dp, stars: attacks.at(-1)?.stars ?? 0,
                    attackCount: attacks.length, totalLooted: attacks.length * 3000, attacks };
            });
            const destroyed = districts.filter(x => x.destructionPercent === 100).length;
            attackLog.push({ defender: { tag: r.tag, name: r.name, level: int(6, 10), badgeUrls: r.badgeUrls }, attackCount: districts.reduce((s, x) => s + x.attackCount, 0),
                districtCount: districts.length, districtsDestroyed: destroyed, districts });
        }
        const defenseLog = Array.from({ length: ongoing ? 1 : int(2, 4) }, () => {
            const r = newRival(), districtCount = 9, destroyed = int(3, 9);
            return { attacker: { tag: r.tag, name: r.name, level: int(6, 10), badgeUrls: r.badgeUrls }, attackCount: int(18, 32), districtCount, districtsDestroyed: destroyed, districts: [] };
        });
        const raid = {
            state: ongoing ? 'ongoing' : 'ended', startTime: coc(start), endTime: coc(finish),
            capitalTotalLoot: members.reduce((s, m) => s + m.capitalResourcesLooted, 0),
            raidsCompleted: attackLog.filter(c => c.districtsDestroyed >= c.districtCount).length,
            totalAttacks: members.reduce((s, m) => s + m.attacks, 0),
            enemyDistrictsDestroyed: attackLog.reduce((s, c) => s + c.districtsDestroyed, 0),
            offensiveReward: ongoing ? 0 : int(900, 1400), defensiveReward: ongoing ? 0 : int(300, 600),
            members, attackLog, defenseLog
        };
        insert('raids', { start_time: raid.startTime, end_time: raid.endTime, state: raid.state, data: JSON.stringify(raid), updated_at: iso(Math.min(NOW, finish)) });
    }
}

/* ---------- Clan Games (22nd - 28th of the last three months) ---------- */
{
    let latest = 0;
    for (let k = 0; k < 4; k++) {
        const base = new Date(NOW);
        const startMs = Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - k, 22, 8);
        if (startMs + 6 * DAY > NOW) continue;
        const season = day(startMs).slice(0, 7);
        const lastChange = startMs + int(4, 6) * DAY;
        insert('clan_games_seasons', { season, started_at: iso(startMs), last_change_at: iso(lastChange), ended_at: iso(lastChange + 36 * HOUR) });
        const d = clamp(dayIndex(startMs), 0, DAYS);
        for (const p of players.filter(x => isMember(x, d))) {
            p.games ??= int(40_000, 400_000);
            const r = rand();
            const pts = r < 0.12 ? 0 : r < 0.45 ? 10_000 : r < 0.75 ? int(4000, 9999) : int(300, 3999);
            insert('clan_games', { season, tag: p.tag, name: p.name, town_hall: thOn(p, d), start_value: p.games, start_at: iso(startMs - int(1, 6) * HOUR),
                value: p.games + pts, value_at: iso(lastChange) });
            p.games += pts + int(0, 2000);
        }
        latest = Math.max(latest, lastChange);
    }
    for (const p of players.filter(x => x.today)) {
        insert('games_players', { tag: p.tag, name: p.name, town_hall: p.th, value: p.games ?? 50_000, value_at: iso(NOW - int(1, 5) * HOUR) });
    }
}

/* ---------- blacklist (Leaders and Co-Leaders only) ---------- */
{
    const by = JSON.stringify({ tag: players[0].tag, name: players[0].name });
    const reasons = ['Skipped both war attacks three wars in a row.', 'Hit other members\' bases during war (ignored the war plan twice).', 'Rude in clan chat after a warning.'];
    const former = players.filter(p => p.leave != null).slice(0, 3);
    sql.push('DELETE FROM blacklist; DELETE FROM blacklist_alerts;');
    former.forEach((p, i) => {
        const at = TODAY0 - (DAYS - p.leave) * DAY + 2 * HOUR;
        insert('blacklist', { tag: p.tag, name: p.name, reason: reasons[i], added_by: by, added_at: at, updated_by: by, updated_at: at });
    });
    // One of them rejoined for a few hours yesterday: the alert waits on the bell until someone marks it handled.
    insert('blacklist_alerts', { tag: former[0].tag, name: former[0].name, seen_at: NOW - 30 * HOUR, left_at: NOW - 27 * HOUR, handled_by: null, handled_at: null });
}

/* ---------- collection status ---------- */
const finished = NOW - 12 * 60_000;
const report = { startedAt: iso(finished - 20_000), finishedAt: iso(finished), steps: { clan: `${CURRENT} members`, cwlTrim: 'done', cwl: 'no active CWL', currentWar: 'inWar', raids: '2 weekends', warlog: 'ok', freezePlans: '0 frozen', history: 'ok' } };
sql.push(`DELETE FROM meta WHERE key IN ('history_base', 'history_json', 'collect_lease', 'bootstrap_lease');`);
insert('meta', { key: 'last_collect', value: JSON.stringify(report) });
insert('meta', { key: 'last_success', value: JSON.stringify(iso(finished)) });
insert('meta', { key: 'data_version', value: JSON.stringify(`demo-${NOW}`) });
insert('meta', { key: 'cwl_trimmed', value: 'true' });

/* ---------- optional demo Leader session (screenshots of the war plan) ---------- */
if (process.env.DEMO_SESSION) {
    const leader = players[0];
    const linkId = 'demo-link';
    insert('discord_links', { tag: leader.tag, discord_id: '100000000000000001', discord_name: 'seeded.leader', name: leader.name, link_id: linkId, created: NOW - 90 * DAY, updated: NOW - 90 * DAY });
    insert('auth_sessions', { id_hash: createHash('sha256').update(process.env.DEMO_SESSION).digest('hex'), link_id: linkId, created: NOW, expires: NOW + 30 * DAY, last_seen: NOW });
    insert('role_cache', { tag: leader.tag, name: leader.name, role: 'leader', in_clan: 1, checked: NOW });
}

/* ---------- write + apply ---------- */
// Same tables the Worker creates (worker/schema.js), so the file can be applied to an empty local database.
const { STATEMENTS } = await import('../worker/schema.js');
const wipe = ['wars', 'cwl_groups', 'raids', 'warlog', 'clan_daily', 'member_daily', 'clan_games', 'clan_games_seasons', 'games_players', 'war_plans']
    .map(t => `DELETE FROM ${t};`);
const out = [...STATEMENTS.map(s => `${s};`), ...wipe, ...sql].join('\n');
mkdirSync('.wrangler', { recursive: true });
writeFileSync('.wrangler/demo-seed.sql', out);
console.log(`Wrote .wrangler/demo-seed.sql (${sql.length} rows). Applying to the local D1 database...`);
if (!process.argv.includes('--sql-only')) {
    execFileSync('npx', ['wrangler', 'd1', 'execute', 'coc-stats', '--local', '--file', '.wrangler/demo-seed.sql'], { stdio: ['ignore', 'ignore', 'inherit'] });
    console.log(`Seeded "${CLAN_NAME}". Start the site with: npm run dev  (then open http://localhost:8787)`);
}
