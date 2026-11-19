/**
 * Blacklist: player tags the clan's leadership has removed for breaking clan
 * rules. Private to Leaders and Co-Leaders (checked in index.js): only they can
 * read it, add or edit entries, remove them, or mark alerts handled.
 *
 * Alerts: whenever a blacklisted player is in the clan's member list (seen by the
 * hourly collection, and every 5 minutes by watchBlacklist while the list has
 * entries), an alert opens for that stay. It stays open on everyone's bell until
 * someone marks it handled; the player leaving closes the stay (left_at) but
 * leaves the alert on the bell until it's handled, so a quick rejoin-and-leave
 * isn't missed. Adding a tag that's in the clan right now opens an alert at once.
 *
 * Writes use the same protection as war plans: accounts linked less than an hour
 * ago, or before the last sync, can't change anything yet (assertSettled).
 */
import { HttpError, readJson, assertSettled } from './plans.js';
import { CocApi, encodeTag } from './coc.js';
import { reserveApiCall } from './auth.js';

const MAX_REASON = 500, MAX_NAME = 40, MAX_ENTRIES = 1000, ALERT_HISTORY = 50;
const bad = (message) => new HttpError(400, message);
const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);

/** "#abc o2" -> "#ABC02". Tags use 0289PYLQGRJCUV only; a letter O is a typo for zero. */
export function normalizeTag(raw) {
    if (typeof raw !== 'string') return null;
    const t = raw.trim().toUpperCase().replace(/^#/, '').replace(/O/g, '0').replace(/\s+/g, '');
    return /^[0289PYLQGRJCUV]{3,12}$/.test(t) ? `#${t}` : null;
}

const by = (user) => JSON.stringify({ tag: user.tag, name: user.name });
const parseBy = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** Tags in the clan's latest stored member list. */
async function currentMembers(db) {
    const { results } = await db.prepare('SELECT tag, name, role FROM member_daily WHERE date = (SELECT MAX(date) FROM member_daily)').all();
    return results;
}

/** { entries, alerts }: every entry (with whether they're in the clan now) and the latest alerts. */
export async function getBlacklist(db) {
    const [{ results: rows }, { results: alerts }, members] = await Promise.all([
        db.prepare('SELECT * FROM blacklist ORDER BY added_at DESC').all(),
        db.prepare('SELECT * FROM blacklist_alerts ORDER BY (handled_at IS NULL) DESC, seen_at DESC LIMIT ?').bind(ALERT_HISTORY).all(),
        currentMembers(db)
    ]);
    const inClan = new Set(members.map(m => m.tag));
    const reasons = new Map(rows.map(r => [r.tag, r.reason]));
    return {
        entries: rows.map(r => ({
            tag: r.tag, name: r.name, reason: r.reason, inClan: inClan.has(r.tag),
            addedBy: parseBy(r.added_by), addedAt: r.added_at, updatedBy: parseBy(r.updated_by), updatedAt: r.updated_at
        })),
        alerts: alerts.map(a => ({
            id: a.id, tag: a.tag, name: a.name, reason: reasons.get(a.tag) ?? null, onList: reasons.has(a.tag),
            seenAt: a.seen_at, leftAt: a.left_at, handledBy: parseBy(a.handled_by), handledAt: a.handled_at
        }))
    };
}

/**
 * Opens an alert for each blacklisted player in `members` without an open stay,
 * and closes the stays of those no longer in it. Returns how many alerts opened.
 */
export async function checkBlacklist(db, members, now = Date.now()) {
    const { results: listed } = await db.prepare('SELECT tag FROM blacklist').all();
    if (!listed.length) return 0;
    const banned = new Set(listed.map(r => r.tag));
    const present = new Map(members.filter(m => banned.has(m.tag)).map(m => [m.tag, m]));
    const { results: open } = await db.prepare('SELECT id, tag FROM blacklist_alerts WHERE left_at IS NULL').all();
    const staying = new Set(open.map(a => a.tag));
    const joined = [...present.values()].filter(m => !staying.has(m.tag));
    const stmts = joined.map(m => db.prepare('INSERT INTO blacklist_alerts (tag, name, seen_at) VALUES (?, ?, ?)').bind(m.tag, m.name ?? null, now));
    for (const a of open) {
        if (!present.has(a.tag)) stmts.push(db.prepare('UPDATE blacklist_alerts SET left_at = ? WHERE id = ?').bind(now, a.id));
    }
    if (stmts.length) await db.batch(stmts);
    return joined.length;
}

/**
 * The 5-minute check between hourly collections: one member-list call, only
 * while the blacklist has entries. Returns a short report, or null when idle.
 */
export async function watchBlacklist(env, now = Date.now()) {
    const db = env.DB;
    const row = await db.prepare('SELECT COUNT(*) n FROM blacklist').first();
    if (!row?.n) return null;
    const data = await new CocApi(env).get(`/clans/${encodeTag(env.CLAN_TAG)}/members?limit=50`);
    if (!data?.items) return 'no member list';
    const opened = await checkBlacklist(db, data.items, now);
    return `${opened} new`;
}

const DAY = 86_400_000;
const FOUND_TTL = DAY;            // a found player can be saved for a day after the lookup
const MISSING_TTL = 60 * 60_000;  // "no such player" is remembered for an hour

const listedInfo = (row) => row ? { name: row.name, reason: row.reason, addedBy: parseBy(row.added_by), addedAt: row.added_at } : null;

/**
 * Who a tag belongs to, using as few Clash API calls as possible: clan members
 * come from the stored roster, and every API answer is kept in player_checks
 * (found: a day; no such player: an hour) and shared by all leaders. Only a tag
 * with no fresh answer costs an API call, which counts against the per-user and
 * site-wide lookup limits. Throws 404 when there's no such player.
 */
async function resolvePlayer(env, tag, user, now) {
    const db = env.DB;
    const known = await db.prepare('SELECT name, town_hall FROM member_daily WHERE tag = ? ORDER BY date DESC LIMIT 1').bind(tag).first();
    if (known) return { tag, name: known.name, townHall: known.town_hall ?? null, clan: null, source: 'roster' };
    const cached = await db.prepare('SELECT found, name, town_hall, clan, checked FROM player_checks WHERE tag = ?').bind(tag).first();
    if (cached && now - cached.checked < (cached.found ? FOUND_TTL : MISSING_TTL)) {
        if (!cached.found) throw new HttpError(404, `No player with tag ${tag}.`);
        return { tag, name: cached.name, townHall: cached.town_hall, clan: cached.clan ? JSON.parse(cached.clan) : null, source: 'cache' };
    }
    if (!user) throw bad(`Search for ${tag} first, so only real players go on the list.`);
    await reserveApiCall(env, 'lookup', user, now);
    let p;
    try { p = await new CocApi(env).get(`/players/${encodeTag(tag)}`); }
    catch { throw new HttpError(502, 'Couldn\'t reach the Clash API to look the tag up. Try again in a minute.'); }
    const found = p ? {
        tag, name: typeof p.name === 'string' ? p.name.slice(0, MAX_NAME) : null, townHall: p.townHallLevel ?? null,
        clan: p.clan ? { tag: p.clan.tag, name: p.clan.name } : null, source: 'api'
    } : null;
    await db.batch([
        db.prepare(`INSERT INTO player_checks (tag, found, name, town_hall, clan, checked) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (tag) DO UPDATE SET found = excluded.found, name = excluded.name, town_hall = excluded.town_hall, clan = excluded.clan, checked = excluded.checked`)
            .bind(tag, found ? 1 : 0, found?.name ?? null, found?.townHall ?? null, found?.clan ? JSON.stringify(found.clan) : null, now),
        db.prepare('DELETE FROM player_checks WHERE checked < ?').bind(now - 7 * DAY)
    ]);
    if (!found) throw new HttpError(404, `No player with tag ${tag}.`);
    return found;
}

/**
 * GET /api/blacklist/lookup/:tag: who a tag belongs to (name, Town Hall, clan),
 * so the form can confirm a real player before saving. A tag already on the
 * blacklist answers with that entry (listed) and makes no API call. The form
 * only asks when told to (search button, Enter or a paste).
 */
export async function lookupPlayer(env, rawTag, user, now = Date.now()) {
    const tag = normalizeTag(rawTag);
    if (!tag) throw bad('That isn\'t a valid player tag.');
    const row = await env.DB.prepare('SELECT * FROM blacklist WHERE tag = ?').bind(tag).first();
    if (row) return { tag, name: row.name, townHall: null, clan: null, listed: listedInfo(row) };
    return resolvePlayer(env, tag, user, now);
}

/**
 * PUT /api/blacklist/:tag, body { reason, mode }: mode "add" (the default) puts a
 * player on the list; it's refused when they're already on it (409) or when the
 * tag hasn't been looked up and found (the name comes from that lookup, never
 * from the request). Mode "edit" changes the reason of an existing entry only;
 * who added it and when stay as they were. Returns the new list.
 */
export async function putEntry(env, rawTag, req, user, now = Date.now()) {
    const db = env.DB;
    const tag = normalizeTag(rawTag);
    if (!tag) throw bad('That isn\'t a valid player tag (like #2PULPGL90).');
    const body = await readJson(req);
    if (!isObj(body)) throw bad('Body must be { "reason": "..." }.');
    const mode = body.mode ?? 'add';
    if (mode !== 'add' && mode !== 'edit') throw bad('mode must be "add" or "edit".');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason) throw bad('Give a reason, so other leaders know why they were removed.');
    if (reason.length > MAX_REASON) throw bad(`Keep the reason under ${MAX_REASON} characters.`);
    await assertSettled(db, user, new Date(now));

    const existing = await db.prepare('SELECT * FROM blacklist WHERE tag = ?').bind(tag).first();
    if (mode === 'edit') {
        if (!existing) throw new HttpError(404, 'That player isn\'t on the blacklist any more.');
        await db.prepare('UPDATE blacklist SET reason = ?, updated_by = ?, updated_at = ? WHERE tag = ?').bind(reason, by(user), now, tag).run();
        return getBlacklist(db);
    }
    if (existing) {
        const added = parseBy(existing.added_by)?.name;
        throw new HttpError(409, `${existing.name || tag} is already on the blacklist${added ? ` (added by ${added})` : ''}. Edit their entry instead.`);
    }
    const n = await db.prepare('SELECT COUNT(*) n FROM blacklist').first();
    if ((n?.n ?? 0) >= MAX_ENTRIES) throw bad(`The blacklist is full (${MAX_ENTRIES} players). Remove some first.`);
    // Only players the roster or a lookup has confirmed: no API call here (user null).
    const player = await resolvePlayer(env, tag, null, now);
    const r = await db.prepare(`INSERT INTO blacklist (tag, name, reason, added_by, added_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (tag) DO NOTHING`).bind(tag, player.name || null, reason, by(user), now, by(user), now).run();
    if (!(r?.meta?.changes > 0)) throw new HttpError(409, `${player.name || tag} was just added by someone else.`);
    // In the clan right now: alert at once rather than at the next sync.
    await checkBlacklist(db, await currentMembers(db), now);
    return getBlacklist(db);
}

/** DELETE /api/blacklist/:tag: takes them off the list (their open alerts are marked handled). */
export async function deleteEntry(db, rawTag, user, now = Date.now()) {
    const tag = normalizeTag(rawTag);
    if (!tag) throw bad('That isn\'t a valid player tag.');
    await assertSettled(db, user, new Date(now));
    const r = await db.prepare('DELETE FROM blacklist WHERE tag = ?').bind(tag).run();
    if (!(r?.meta?.changes > 0)) throw new HttpError(404, 'That player isn\'t on the blacklist.');
    await db.prepare('UPDATE blacklist_alerts SET handled_by = ?, handled_at = ? WHERE tag = ? AND handled_at IS NULL').bind(by(user), now, tag).run();
    return getBlacklist(db);
}

/** POST /api/blacklist/alerts/:id/handled: clears an alert from everyone's bell. */
export async function handleAlert(db, id, user, now = Date.now()) {
    if (!/^\d{1,12}$/.test(id)) throw bad('Unknown alert.');
    await assertSettled(db, user, new Date(now));
    const r = await db.prepare('UPDATE blacklist_alerts SET handled_by = ?, handled_at = ? WHERE id = ? AND handled_at IS NULL').bind(by(user), now, Number(id)).run();
    if (!(r?.meta?.changes > 0)) {
        const exists = await db.prepare('SELECT 1 FROM blacklist_alerts WHERE id = ?').bind(Number(id)).first();
        if (!exists) throw new HttpError(404, 'Unknown alert.');
    }
    return getBlacklist(db);
}
