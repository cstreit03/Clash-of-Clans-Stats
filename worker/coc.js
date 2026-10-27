/**
 * Clash of Clans API client + small helpers for the API's data formats.
 */

/** Every upstream request (headers and body) must finish within this. */
export const COC_TIMEOUT_MS = 8000;

/** Thrown when the CoC API (or the proxy) doesn't answer in time; `.timeout` is true. */
export class CocTimeoutError extends Error {
    constructor(what) {
        super(`CoC API timed out after ${COC_TIMEOUT_MS / 1000}s for ${what}`);
        this.name = 'CocTimeoutError';
        this.timeout = true;
    }
}

const isAbort = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError';

export class CocApi {
    constructor(env) {
        if (!env.COC_API_TOKEN) {
            // Name-only hint for near-miss names. This message is public (/api/status), so only
            // plain env-style names are shown; anything else is just counted.
            const similar = Object.keys(env).filter(k => /token|coc|api/i.test(k) && k !== 'COC_API_BASE');
            const shown = similar.filter(k => /^[A-Z0-9_]{1,40}$/.test(k));
            const other = similar.length - shown.length;
            const parts = [];
            if (shown.length) parts.push(`the Worker does see: ${shown.join(', ')}`);
            if (other) parts.push(`${other} other similarly named variable${other === 1 ? '' : 's'} with lower-case letters, spaces or other characters`);
            throw new Error(`COC_API_TOKEN secret is not set` + (parts.length ? ` (${parts.join('; ')})` : ' (no similarly named variable found)'));
        }
        this.base = env.COC_API_BASE || 'https://cocproxy.royaleapi.dev/v1';
        this.token = env.COC_API_TOKEN;
    }

    /**
     * fetch() with a COC_TIMEOUT_MS deadline covering the whole exchange; `read`
     * consumes the response inside the deadline. Timeouts become CocTimeoutError.
     */
    async request(url, init, what, read) {
        try {
            const res = await fetch(url, { ...init, signal: AbortSignal.timeout(COC_TIMEOUT_MS) });
            return await read(res);
        } catch (e) {
            if (isAbort(e)) throw new CocTimeoutError(what);
            throw e;
        }
    }

    /**
     * GET a path; returns parsed JSON, or null for "not found" statuses
     * (404 by default; the CWL group endpoint also answers 500 outside league week).
     */
    async get(path, { nullOn = [404] } = {}) {
        return this.request(`${this.base}${path}`, {
            headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' }
        }, path, async (res) => {
            if (nullOn.includes(res.status)) return null;
            if (!res.ok) {
                const body = await res.text().catch(e => { if (isAbort(e)) throw e; return ''; });
                throw new Error(`CoC API ${res.status} for ${path}: ${body.slice(0, 200)}`);
            }
            return res.json();
        });
    }

    /**
     * Checks a player's in-game API token (Settings > More Settings > API Token).
     * Returns 'ok', 'invalid' or 'notFound'. The token is only forwarded: it is
     * never logged, stored or put in an error message.
     */
    async verifyPlayerToken(tag, token) {
        return this.request(`${this.base}/players/${encodeTag(tag)}/verifytoken`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ token })
        }, 'verifytoken', async (res) => {
            if (res.status === 404) return 'notFound';
            if (!res.ok) throw new Error(`CoC API ${res.status} for verifytoken`);
            // The response echoes the token, so only the status field is read.
            const data = await res.json().catch(e => { if (isAbort(e)) throw e; return null; });
            return data?.status === 'ok' ? 'ok' : 'invalid';
        });
    }
}

export const encodeTag = (tag) => encodeURIComponent(tag.startsWith('#') ? tag : `#${tag}`);

/** "20260415T020302.000Z" -> Date */
export function parseCocDate(s) {
    if (!s) return null;
    return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13), +s.slice(13, 15)));
}

/** Date -> "YYYY-MM-DD" (UTC) */
export const isoDay = (d = new Date()) => d.toISOString().slice(0, 10);

/** Puts `clanTag` on the `clan` side of a war (CWL wars can list us as opponent). */
export function normalizeWar(war, clanTag) {
    if (war?.opponent?.tag === clanTag) {
        return { ...war, clan: war.opponent, opponent: war.clan };
    }
    return war;
}

/** 'victory' | 'loss' | 'draw' from the clan's perspective. */
export function warResult(war) {
    const cs = war.clan?.stars || 0, os = war.opponent?.stars || 0;
    if (cs !== os) return cs > os ? 'victory' : 'loss';
    const cd = war.clan?.destructionPercentage || 0, od = war.opponent?.destructionPercentage || 0;
    if (cd !== od) return cd > od ? 'victory' : 'loss';
    return 'draw';
}
