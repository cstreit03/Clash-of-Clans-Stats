/**
 * D1 schema. Applied automatically (idempotent) before the Worker first touches
 * the database, so a fresh deploy needs no migration step.
 */
const STATEMENTS = [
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
    `CREATE TABLE IF NOT EXISTS war_plans ( war_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL )`,
    // Accounts (worker/auth.js). Times are epoch milliseconds; tokens are stored as SHA-256 hex only.
    `CREATE TABLE IF NOT EXISTS users ( tag TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, pw_alg TEXT NOT NULL, pw_iter INTEGER NOT NULL, pw_salt TEXT NOT NULL, pw_hash TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS sessions ( id_hash TEXT PRIMARY KEY, tag TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, last_seen INTEGER NOT NULL )`,
    `CREATE INDEX IF NOT EXISTS sessions_tag ON sessions (tag)`,
    `CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires)`,
    `CREATE TABLE IF NOT EXISTS verify_tickets ( id_hash TEXT PRIMARY KEY, tag TEXT NOT NULL, name TEXT, role TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL )`,
    `CREATE TABLE IF NOT EXISTS auth_attempts ( scope TEXT NOT NULL, key TEXT NOT NULL, at INTEGER NOT NULL )`,
    `CREATE INDEX IF NOT EXISTS auth_attempts_key ON auth_attempts (scope, key, at)`,
    `CREATE TABLE IF NOT EXISTS role_cache ( tag TEXT PRIMARY KEY, name TEXT, role TEXT, in_clan INTEGER NOT NULL, checked INTEGER NOT NULL )`
];

let ready = null;

export function ensureSchema(db) {
    ready ??= db.batch(STATEMENTS.map(s => db.prepare(s))).catch(e => { ready = null; throw e; });
    return ready;
}
