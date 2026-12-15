/**
 * D1 schema. Applied automatically (idempotent) before the Worker first touches
 * the database, so a fresh deploy needs no migration step.
 */
export const STATEMENTS = [
    `CREATE TABLE IF NOT EXISTS wars ( id TEXT PRIMARY KEY, kind TEXT NOT NULL, ours INTEGER NOT NULL DEFAULT 1, season TEXT, round INTEGER, state TEXT, start_time TEXT, end_time TEXT, data TEXT NOT NULL, updated_at TEXT NOT NULL )`,
    `CREATE INDEX IF NOT EXISTS wars_start ON wars (ours, start_time)`,
    `CREATE INDEX IF NOT EXISTS wars_season ON wars (season)`,
    `CREATE TABLE IF NOT EXISTS cwl_groups ( season TEXT PRIMARY KEY, state TEXT, data TEXT NOT NULL, updated_at TEXT NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS raids ( start_time TEXT PRIMARY KEY, end_time TEXT, state TEXT, data TEXT NOT NULL, updated_at TEXT NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS warlog ( end_time TEXT PRIMARY KEY, result TEXT, data TEXT NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS clan_daily ( date TEXT PRIMARY KEY, member_count INTEGER, clan_level INTEGER, clan_points INTEGER, capital_points INTEGER, war_wins INTEGER, war_losses INTEGER, war_ties INTEGER, war_win_streak INTEGER, data TEXT NOT NULL, updated_at TEXT NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS member_daily ( date TEXT NOT NULL, tag TEXT NOT NULL, name TEXT, role TEXT, town_hall INTEGER, exp_level INTEGER, trophies INTEGER, donations INTEGER, donations_received INTEGER, data TEXT NOT NULL, PRIMARY KEY (date, tag) )`,
    `CREATE INDEX IF NOT EXISTS member_daily_tag ON member_daily (tag, date)`,
    `CREATE TABLE IF NOT EXISTS meta ( key TEXT PRIMARY KEY, value TEXT )`,
    // War plans, keyed by war id (data: { strategy, optedOut, assignments, rules, updatedAt }).
    // Clan Games (worker/games.js): each member's Games Champion achievement per season (YYYY-MM, the month it
    // started): the baseline (start_value, read at start_at) and the latest reading. Points = value - start_value.
    // Every member's latest Games Champion reading (read all month: it is the baseline when a season starts).
    `CREATE TABLE IF NOT EXISTS games_players ( tag TEXT PRIMARY KEY, name TEXT, town_hall INTEGER, value INTEGER NOT NULL, value_at TEXT NOT NULL )`,
    // Seasons detected from rising achievement values: started_at = first rise seen; ended_at set after 36 h without a change.
    `CREATE TABLE IF NOT EXISTS clan_games_seasons ( season TEXT PRIMARY KEY, started_at TEXT NOT NULL, last_change_at TEXT NOT NULL, ended_at TEXT )`,
    `CREATE TABLE IF NOT EXISTS clan_games ( season TEXT NOT NULL, tag TEXT NOT NULL, name TEXT, town_hall INTEGER, start_value INTEGER NOT NULL, start_at TEXT NOT NULL, value INTEGER NOT NULL, value_at TEXT NOT NULL, PRIMARY KEY (season, tag) )`,
    `CREATE TABLE IF NOT EXISTS war_plans ( war_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL )`,
    // Blacklist (worker/blacklist.js): players removed for breaking clan rules, and an alert per stay when one is back
    // in the clan. Times are epoch milliseconds; added_by / updated_by / handled_by are JSON { tag, name }.
    `CREATE TABLE IF NOT EXISTS blacklist ( tag TEXT PRIMARY KEY, name TEXT, reason TEXT NOT NULL, added_by TEXT, added_at INTEGER NOT NULL, updated_by TEXT, updated_at INTEGER NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS blacklist_alerts ( id INTEGER PRIMARY KEY AUTOINCREMENT, tag TEXT NOT NULL, name TEXT, seen_at INTEGER NOT NULL, left_at INTEGER, handled_by TEXT, handled_at INTEGER )`,
    `CREATE INDEX IF NOT EXISTS blacklist_alerts_open ON blacklist_alerts (left_at, tag)`,
    // Clash API player lookups for the blacklist form (found = 0: no such player), shared by all leaders and pruned after a week.
    `CREATE TABLE IF NOT EXISTS player_checks ( tag TEXT PRIMARY KEY, found INTEGER NOT NULL, name TEXT, town_hall INTEGER, clan TEXT, checked INTEGER NOT NULL )`,
    // Accounts (worker/auth.js): Sign in with Discord. Times are epoch milliseconds; tokens are stored as SHA-256 hex only.
    // The email + password tables of earlier versions are dropped (no emails or password hashes are kept). Their
    // names are never reused, so dropping them on every first run of an isolate is a no-op once they are gone.
    `DROP TABLE IF EXISTS users`,
    `DROP TABLE IF EXISTS sessions`,
    `DROP TABLE IF EXISTS verify_tickets`,
    // One row per linked player: one Discord account per player and one player per Discord account.
    // link_id is random per link; sessions belong to it, so unlinking / moving the player ends them.
    `CREATE TABLE IF NOT EXISTS discord_links ( tag TEXT PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, discord_name TEXT, name TEXT, link_id TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, updated INTEGER NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS auth_sessions ( id_hash TEXT PRIMARY KEY, link_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, last_seen INTEGER NOT NULL )`,
    `CREATE INDEX IF NOT EXISTS auth_sessions_link ON auth_sessions (link_id)`,
    `CREATE INDEX IF NOT EXISTS auth_sessions_expires ON auth_sessions (expires)`,
    // Pending Discord sign-ins live only in the sealed __Host-oauth cookie (auth.js); the table an earlier
    // version kept them in is dropped. Like the other DROPs here this runs on each isolate's first request
    // (a no-op once the table is gone), so the name `oauth_states` must never be used again.
    `DROP TABLE IF EXISTS oauth_states`,
    // Link tickets (after Discord, before a player is linked) live only in the sealed __Host-link cookie, so a
    // Discord account that never links leaves no row behind; the table they were kept in is dropped. The name
    // `link_tickets` must never be used again.
    `DROP TABLE IF EXISTS link_tickets`,
    // Rate-limit counters: one row per (scope, key, window, sub); keys are HMAC-SHA256 hex. WITHOUT ROWID
    // and no secondary index, so an increment is a single row write.
    `CREATE TABLE IF NOT EXISTS auth_limits ( scope TEXT NOT NULL, key TEXT NOT NULL, win INTEGER NOT NULL, sub TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL, PRIMARY KEY (scope, key, win, sub) ) WITHOUT ROWID`,
    // Replaced by auth_limits (a row per attempt cost too many D1 writes).
    `DROP TABLE IF EXISTS auth_attempts`,
    // Current roles of linked players (and the player being linked). in_clan: 1 in the clan, 0 not in it,
    // -1 the live lookup failed at `checked`.
    // Clan rules (worker/rules.js): a leader's decision on one "needs action" item. key = ruleId|tag|period;
    // status 'done' or 'skip'; by is JSON { tag, name }; at is epoch milliseconds.
    `CREATE TABLE IF NOT EXISTS rule_actions ( key TEXT PRIMARY KEY, status TEXT NOT NULL, by TEXT, at INTEGER NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS role_cache ( tag TEXT PRIMARY KEY, name TEXT, role TEXT, in_clan INTEGER NOT NULL, checked INTEGER NOT NULL )`
];

let ready = null;

export function ensureSchema(db) {
    ready ??= db.batch(STATEMENTS.map(s => db.prepare(s)))
        .catch(e => { ready = null; throw e; });
    return ready;
}
