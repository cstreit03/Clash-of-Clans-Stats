/**
 * Read-only JSON endpoints consumed by the dashboard.
 *
 * Cost matters on the free tier (D1: 5M rows read per day; 10 ms CPU per
 * request), so the big responses are built without parsing stored JSON:
 * - wars, raids and CWL: the stored JSON is spliced into the response as text
 * - history: built once per collection (rebuildHistory) and stored whole in meta
 */
import { getMeta, setMeta } from './store.js';
import { parseCocDate, isoDay } from './coc.js';

/** A response body that is already JSON text (sent as is). */
export class RawJson {
    constructor(text) { this.text = text; }
}

const parseRows = (rows) => rows.map(r => JSON.parse(r.data));

/** Adds `fields` to the JSON object text `data` (later keys win, like `{ ...data, ...fields }`). */
export function withFields(data, fields) {
    const extra = Object.entries(fields).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v ?? null)}`).join(',');
    const body = data.trimEnd();
    if (!body.endsWith('}')) throw new Error('stored row is not a JSON object');
    const inner = body.slice(0, -1).trimEnd();
    return inner.endsWith('{') ? `${inner}${extra}}` : `${inner},${extra}}`;
}

async function latestDate(db) {
    const row = await db.prepare('SELECT MAX(date) AS d FROM member_daily').first();
    return row?.d || null;
}

async function membersOn(db, date) {
    const { results } = await db.prepare('SELECT data FROM member_daily WHERE date = ?').bind(date).all();
    return parseRows(results);
}

/** Latest clan profile with its current roster. */
export async function getClan(db) {
    const row = await db.prepare('SELECT date, data FROM clan_daily ORDER BY date DESC LIMIT 1').first();
    if (!row) return null;
    const date = await latestDate(db);
    return { ...JSON.parse(row.data), memberList: date ? await membersOn(db, date) : [], snapshotDate: row.date };
}

/** Days with a roster snapshot, newest first (clan_daily has one row per snapshot day). */
export async function getMemberDates(db) {
    const { results } = await db.prepare('SELECT date FROM clan_daily ORDER BY date DESC').all();
    return results.map(r => r.date);
}

export async function getMembers(db, date) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : await latestDate(db);
    return { date: d, members: d ? await membersOn(db, d) : [] };
}

export async function getWars(db, now = new Date()) {
    const { results } = await db.prepare(
        'SELECT id, kind, season, round, state, end_time, data FROM wars WHERE ours = 1 ORDER BY start_time').all();
    const items = results
        // A preparation snapshot whose end has passed was a cancelled/re-matched search.
        .filter(r => !(r.state === 'preparation' && parseCocDate(r.end_time) < now))
        .map(r => withFields(r.data, { id: r.id, filename: r.id, kind: r.kind, season: r.season, round: r.round }));
    return new RawJson(`[${items.join(',')}]`);
}

export async function getRaids(db) {
    const { results } = await db.prepare('SELECT data FROM raids ORDER BY start_time DESC').all();
    return new RawJson(`[${results.map(r => r.data).join(',')}]`);
}

/**
 * Every CWL season we have: the group and the OTHER clans' wars (scores only,
 * for the standings). Our own CWL wars are in /api/wars (kind 'cwl', with the
 * same season); the dashboard joins them.
 */
export async function getCwl(db) {
    const groups = (await db.prepare('SELECT season, state, data FROM cwl_groups ORDER BY season DESC').all()).results;
    if (!groups.length) return new RawJson('[]');
    const wars = (await db.prepare(
        "SELECT id, season, round, data FROM wars WHERE season IS NOT NULL AND kind = 'cwl' AND ours = 0 ORDER BY round").all()).results;
    const bySeason = new Map();
    for (const w of wars) {
        const list = bySeason.get(w.season) || [];
        list.push(withFields(w.data, { id: w.id, filename: w.id, kind: 'cwl', ours: false, season: w.season, round: w.round }));
        bySeason.set(w.season, list);
    }
    const seasons = groups.map(g => `{"season":${JSON.stringify(g.season)},"state":${JSON.stringify(g.state)},"group":${g.data},"wars":[${(bySeason.get(g.season) || []).join(',')}]}`);
    return new RawJson(`[${seasons.join(',')}]`);
}

/* ---------------- History (derived once per collection) ---------------- */

const HISTORY_BASE = 'history_base';   // events/joinedAt folded through the last closed day, plus that day's roster
const HISTORY_JSON = 'history_json';   // the full /api/history response
const HISTORY_MAX = 1_900_000;         // D1 rows are limited to 2 MB

/** Folds one day's roster into `state` (joins, departures, join dates). */
function applyDay(state, date, roster) {
    const prev = state.roster;
    if (!prev) {
        for (const tag of roster.keys()) state.joinedAt[tag] = { date, beforeTracking: true };
        state.trackingSince = date;
    } else {
        for (const [tag, m] of roster) {
            if (!prev.has(tag)) {
                state.events.push({ date, type: 'join', tag, name: m.name, townHall: m.town_hall });
                state.joinedAt[tag] = { date, beforeTracking: false };
            }
        }
        for (const [tag, m] of prev) {
            if (!roster.has(tag)) state.events.push({ date, type: 'leave', tag, name: m.name, townHall: m.town_hall, role: m.role });
        }
    }
    state.roster = roster;
}

/**
 * Rebuilds the stored /api/history response: clan counters per day, roster
 * joins/leaves from consecutive daily snapshots, each member's join date and
 * the API war log. Days before the newest snapshot never change, so they are
 * folded into `history_base` once; each run only reads the new days' rosters.
 * Returns the JSON text.
 */
export async function rebuildHistory(db, { store = true } = {}) {
    const saved = await getMeta(db, HISTORY_BASE);
    const state = {
        through: saved?.through || null,
        trackingSince: saved?.trackingSince || null,
        events: saved?.events || [],
        joinedAt: saved?.joinedAt || {},
        roster: saved?.roster ? new Map(Object.entries(saved.roster).map(([tag, [name, town_hall, role]]) => [tag, { name, town_hall, role }])) : null
    };
    const { results } = await db.prepare('SELECT date, tag, name, town_hall, role FROM member_daily WHERE date > ? ORDER BY date, tag')
        .bind(state.through || '').all();
    const days = new Map();
    for (const r of results) {
        if (!days.has(r.date)) days.set(r.date, new Map());
        days.get(r.date).set(r.tag, r);
    }
    const dates = [...days.keys()];
    // Every day but the newest is closed (only today's snapshot is rewritten).
    for (const d of dates.slice(0, -1)) { applyDay(state, d, days.get(d)); state.through = d; }
    if (store && dates.length > 1) {
        await setMeta(db, HISTORY_BASE, {
            through: state.through, trackingSince: state.trackingSince, events: state.events, joinedAt: state.joinedAt,
            roster: Object.fromEntries([...state.roster].map(([tag, m]) => [tag, [m.name, m.town_hall, m.role]]))
        });
    }
    const out = { ...state, events: [...state.events], joinedAt: { ...state.joinedAt } };
    if (dates.length) applyDay(out, dates[dates.length - 1], days.get(dates[dates.length - 1]));

    const clanDaily = (await db.prepare(`SELECT date, member_count, clan_level, clan_points, capital_points,
        war_wins, war_losses, war_ties, war_win_streak FROM clan_daily ORDER BY date`).all()).results;
    const warlog = (await db.prepare('SELECT data FROM warlog ORDER BY end_time').all()).results;
    const head = JSON.stringify({ clanDaily, events: out.events, joinedAt: out.joinedAt, trackingSince: out.trackingSince || null });
    const text = `${head.slice(0, -1)},"warlog":[${warlog.map(r => r.data).join(',')}]}`;
    if (store) {
        if (text.length <= HISTORY_MAX) {
            await db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').bind(HISTORY_JSON, text).run();
        } else {
            // Too big for one row: requests rebuild it instead (slower, still correct).
            console.error('history too large to store', text.length);
            await db.prepare('DELETE FROM meta WHERE key = ?').bind(HISTORY_JSON).run();
        }
    }
    return text;
}

/** GET /api/history: the response stored by the last collection (built now if there is none). */
export async function getHistory(db) {
    const row = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(HISTORY_JSON).first();
    return new RawJson(row?.value ?? await rebuildHistory(db));
}

export async function getPlayer(db, tag) {
    const { results } = await db.prepare(`SELECT date, name, role, town_hall, exp_level, trophies, donations, donations_received
        FROM member_daily WHERE tag = ? ORDER BY date`).bind(tag).all();
    return { tag, daily: results };
}

export const DONATIONS_MAX_DAYS = 400;

/**
 * Donated/received counters per member per day from `from` (YYYY-MM-DD) on:
 * { from, players: { tag: [[date, donated, received], ...] } }, oldest first.
 * `from` is clamped to the last DONATIONS_MAX_DAYS days (also when omitted).
 * The counters reset each season; the dashboard sums the daily increases.
 */
export function donationsSince(from, today = isoDay()) {
    const earliest = isoDay(new Date(Date.parse(`${today}T00:00:00Z`) - DONATIONS_MAX_DAYS * 86400_000));
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(from || '') && !Number.isNaN(Date.parse(`${from}T00:00:00Z`));
    return valid && from > earliest ? from : earliest;
}

export async function getDonations(db, from, today = isoDay()) {
    const since = donationsSince(from, today);
    // A range on the primary key (date, tag): reads only the rows it returns.
    const { results } = await db.prepare('SELECT date, tag, donations, donations_received FROM member_daily WHERE date >= ? ORDER BY date')
        .bind(since).all();
    const players = {};
    for (const r of results) (players[r.tag] ??= []).push([r.date, r.donations, r.donations_received]);
    return { from: since, players };
}

/* ---------------- Activity ---------------- */

export const ACTIVITY_DAYS = 90;
/** Signals that a member played that day (the Clash API has no "last online"). */
export const SIGNAL = { donated: 1, received: 2, xp: 4, builder: 8 };

/**
 * GET /api/activity: for each member seen in the last ACTIVITY_DAYS days, the
 * days they were on, from the daily roster snapshots. A day counts as active
 * when, compared with their previous snapshot, they donated, received troops
 * (they asked for them), gained XP or their Builder Base trophies moved
 * (Builder Base trophies only change in their own battles). Home trophies are
 * left out: defences move them while the player is offline.
 * { from, through, players: { tag: { first, last, days: [[date, signals, donated, received], ...] } } }
 * where `days` lists active days only, oldest first, and first / last are the
 * first and last snapshot days of the window the player appears in.
 */
export async function getActivity(db, today = isoDay()) {
    const from = isoDay(new Date(Date.parse(`${today}T00:00:00Z`) - ACTIVITY_DAYS * 86400_000));
    // One extra day before the window gives every player a baseline.
    const base = isoDay(new Date(Date.parse(`${from}T00:00:00Z`) - 86400_000));
    const { results } = await db.prepare(`SELECT date, tag, exp_level, donations, donations_received,
            json_extract(data, '$.builderBaseTrophies') AS bb
        FROM member_daily WHERE date >= ? ORDER BY tag, date`).bind(base).all();
    const players = {};
    let prev = null, through = null;
    // Counters reset each season: a drop means a reset, so the new value is all gain.
    const gain = (cur, old) => cur == null || old == null ? 0 : cur >= old ? cur - old : cur;
    for (const r of results) {
        if (!through || r.date > through) through = r.date;
        if (!prev || prev.tag !== r.tag) prev = null;
        if (r.date >= from) {
            const p = (players[r.tag] ??= { first: r.date, last: r.date, days: [] });
            p.last = r.date;
            if (prev) {
                const donated = gain(r.donations, prev.donations), received = gain(r.donations_received, prev.donations_received);
                const signals = (donated > 0 ? SIGNAL.donated : 0) | (received > 0 ? SIGNAL.received : 0)
                    | (r.exp_level > prev.exp_level ? SIGNAL.xp : 0) | (r.bb != null && prev.bb != null && r.bb !== prev.bb ? SIGNAL.builder : 0);
                if (signals) p.days.push([r.date, signals, donated, received]);
            }
        }
        prev = r;
    }
    return { from, through, players };
}

/* ---------------- Status ---------------- */

const SAFE_ERRORS = [/^COC_API_TOKEN secret is not set/, /^CLAN_TAG is not set in wrangler\.toml/, /^clan not found$/];

/**
 * A short, safe description of a collection error for /api/status: no raw
 * upstream text (it can carry IPs or other details), only known messages or
 * the CoC API status with its `reason` code, e.g. "CoC API 403 (accessDenied.invalidIp)".
 */
export function publicReason(message) {
    const s = String(message ?? '');
    for (const re of SAFE_ERRORS) { const m = s.match(re); if (m) return m[0]; }
    const api = s.match(/^CoC API (\d{3})\b/);
    if (api) {
        const reason = s.match(/"reason"\s*:\s*"([A-Za-z][A-Za-z0-9._-]{0,63})"/);
        return `CoC API ${api[1]}${reason ? ` (${reason[1]})` : ''}`;
    }
    return 'failed (see the Worker logs)';
}

const publicStep = (v) => typeof v === 'string' && v.startsWith('error')
    ? `error: ${publicReason(v.replace(/^error:\s*/, ''))}` : 'ok';

/** A collection report as /api/status shows it: per-step ok / error with a safe reason, and timestamps. */
export function publicReport(r) {
    if (!r || typeof r !== 'object') return null;
    const out = { startedAt: r.startedAt ?? null, finishedAt: r.finishedAt ?? null };
    if (r.bootstrap) out.bootstrap = true;
    if (r.warOnly) out.warOnly = true;
    if (r.manual) out.manual = true;
    if (r.error) out.error = publicReason(r.error);
    out.steps = Object.fromEntries(Object.entries(r.steps || {}).map(([k, v]) => [k, publicStep(v)]));
    return out;
}

/** The sync button's cooldown: one manual sync per 15 minutes, none within 15 minutes of a successful collection. */
export const MANUAL_SYNC_MS = 15 * 60_000;

/** When the next manual sync is allowed (ISO), or null when it is now. */
function nextSyncAt(meta, now = Date.now()) {
    const times = [meta.manual_sync?.startedAt, meta.last_success]
        .map(t => typeof t === 'string' ? Date.parse(t) : NaN).filter(t => !Number.isNaN(t));
    const next = times.length ? Math.max(...times) + MANUAL_SYNC_MS : 0;
    return next > now ? new Date(next).toISOString() : null;
}

export async function getStatus(db) {
    const { results } = await db.prepare("SELECT key, value FROM meta WHERE key IN ('last_collect', 'last_success', 'manual_sync')").all();
    const meta = Object.fromEntries(results.map(r => [r.key, JSON.parse(r.value)]));
    return {
        lastCollect: publicReport(meta.last_collect),
        lastSuccess: typeof meta.last_success === 'string' ? meta.last_success : null,
        nextSyncAt: nextSyncAt(meta)
    };
}
