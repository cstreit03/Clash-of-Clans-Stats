/**
 * Loads everything the dashboard shows from the Worker's /api (data collected hourly).
 */

async function getJSON(path) {
    // no-cache: revalidate so the reload button shows the newest collected data.
    const res = await fetch(path, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
}

export const store = {
    clan: null,
    wars: [],          // tracked wars (regular + CWL), newest first
    raids: [],         // newest first
    cwl: [],           // seasons, newest first
    history: null,     // { clanDaily, events, joinedAt, warlog, trackingSince }
    status: null,
    memberDates: [],
    warPlans: { defaults: null, plans: {} },   // shared war plans by war id
    session: null,     // { tag, name, role } when signed in (role: current clan role, null if not in the clan)
    loaded: false
};

export async function loadAll() {
    const keys = ['clan', 'wars', 'raids', 'cwl', 'history', 'status', 'memberDates', 'warPlans'];
    const paths = ['api/clan', 'api/wars', 'api/raids', 'api/cwl', 'api/history', 'api/status', 'api/members/dates', 'api/war-plans'];
    const sessionReq = loadSession();
    const results = await Promise.allSettled(paths.map(getJSON));
    results.forEach((r, i) => {
        if (r.status === 'fulfilled') store[keys[i]] = r.value;
        else console.error(`Could not load ${paths[i]}`, r.reason);
    });
    store.session = await sessionReq;
    store.wars = [...(store.wars || [])].reverse();
    store.raids = store.raids || [];
    store.cwl = store.cwl || [];
    store.warPlans = { defaults: store.warPlans?.defaults || null, plans: store.warPlans?.plans || {} };
    store.loaded = true;
    return store;
}

/** The signed-in user, or null. Never cached. */
export async function loadSession() {
    try {
        const res = await fetch('api/auth/me', { cache: 'no-store', credentials: 'same-origin' });
        if (!res.ok) return null;
        return (await res.json()).user || null;
    } catch (e) {
        console.error('Could not load the session', e);
        return null;
    }
}

/**
 * POST to the Worker. Sends the cookie and the X-Requested-With header the
 * Worker's CSRF check requires. Resolves { ok, status, data } (never throws on HTTP errors).
 */
export async function apiPost(path, body = {}) {
    let res;
    try {
        res = await fetch(path, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
            body: JSON.stringify(body)
        });
    } catch {
        return { ok: false, status: 0, data: { error: 'Couldn\'t reach the server. Check your connection and try again.' } };
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !data.error) data.error = `Something went wrong (${res.status}).`;
    return { ok: res.ok, status: res.status, data };
}

export const fetchMembersOn = (date) => getJSON(`api/members?date=${encodeURIComponent(date)}`);
export const fetchPlayer = (tag) => getJSON(`api/players/${encodeURIComponent(tag)}`);
export const fetchDonations = (from) => getJSON(from ? `api/donations?from=${encodeURIComponent(from)}` : 'api/donations');

/**
 * Saves a war plan (or the default rules, id 'defaults') as the signed-in user.
 * Throws with the Worker's message (and .status) on failure; on success updates the store.
 */
export async function saveWarPlan(id, body) {
    const res = await fetch(`api/war-plans/${encodeURIComponent(id)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Saving failed (${res.status})`), { status: res.status });
    if (id === 'defaults') store.warPlans.defaults = data;
    else store.warPlans.plans[id] = data;
    return data;
}

/** First error of the last collection run when it failed to fetch the clan. */
export function collectError() {
    const r = store.status?.lastCollect;
    if (!r) return null;
    if (r.error) return r.error;
    const clan = r.steps?.clan;
    return typeof clan === 'string' && clan.startsWith('error') ? clan.replace(/^error: /, '') : null;
}

export const members = () => store.clan?.memberList || [];
export const ourTag = () => store.clan?.tag;
