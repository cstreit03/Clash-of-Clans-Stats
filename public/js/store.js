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
    cwl: [],           // seasons, newest first; each season's `wars` = our CWL wars (from /api/wars) + the other clans' (scores only)
    history: null,     // { clanDaily, events, joinedAt, warlog, trackingSince }
    activity: null,    // Activity: { from, through, players: { tag: { first, last, days: [[date, signals, donated, received]] } } }
    games: null,       // Clan Games: { seasons: [{ season, start, end, lastChange, players }] }, newest first
    status: null,
    memberDates: [],
    // War plans are private to signed-in clan members (loaded after the session).
    warPlans: { defaults: null, plans: {} },
    // 'unloaded' | 'loading' | 'ok' | 'signedOut' | 'forbidden' (signed in, not a clan member) | 'error'
    warPlansState: 'unloaded',
    session: null,     // { tag, name, role } when signed in (role: current clan role, null if not in the clan)
    // Sign-in state from /api/auth/me: whether Discord sign-in is set up, the signed-in user's Discord
    // username, and a pending link (signed in with Discord, player not linked yet): { discordUsername, expiresIn }.
    auth: { signIn: true, discordUsername: null, link: null },
    returnTo: null,    // the page to come back to after signing in (a "#/..." route)
    loaded: false
};

const emptyPlans = () => ({ defaults: null, plans: {} });

/** Forgets loaded war plans (sign-out, or a different user signed in). */
export function resetWarPlans(state = 'unloaded') {
    store.warPlans = emptyPlans();
    store.warPlansState = state;
}

let plansRequest = null;

/**
 * Loads the war plans for the signed-in member. Resolves the new
 * store.warPlansState; 401/403 are expected states, not errors.
 */
export function loadWarPlans() {
    if (!store.session) { resetWarPlans('signedOut'); return Promise.resolve(store.warPlansState); }
    if (!store.session.role) { resetWarPlans('forbidden'); return Promise.resolve(store.warPlansState); }
    plansRequest ??= (async () => {
        store.warPlansState = 'loading';
        try {
            const res = await fetch('api/war-plans', { cache: 'no-store', credentials: 'same-origin' });
            if (res.status === 401) resetWarPlans('signedOut');
            else if (res.status === 403) resetWarPlans('forbidden');
            else if (!res.ok) throw new Error(`api/war-plans: ${res.status}`);
            else {
                const data = await res.json();
                store.warPlans = { defaults: data?.defaults || null, plans: data?.plans || {} };
                store.warPlansState = 'ok';
            }
        } catch (e) {
            console.error('Could not load war plans', e);
            resetWarPlans('error');
        } finally {
            plansRequest = null;
        }
        return store.warPlansState;
    })();
    return plansRequest;
}

/** Re-reads one war's plan (after a save conflict). Updates the store; resolves the plan or null. */
export async function reloadWarPlan(id) {
    const res = await fetch(`api/war-plans/${encodeURIComponent(id)}`, { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) throw Object.assign(new Error(`Could not reload the plan (${res.status})`), { status: res.status });
    const data = await res.json();
    if (data.plan) store.warPlans.plans[id] = data.plan;
    else delete store.warPlans.plans[id];
    store.warPlans.defaults = data.defaults || store.warPlans.defaults;
    return data.plan;
}

// Sign-in / sign-out happen on the account page (account.js), which announces them with this event.
// Plans belong to whoever is signed in, so drop them; views load them again when needed.
if (typeof window !== 'undefined') {
    let lastTag = null;
    window.addEventListener('session-change', () => {
        const tag = store.session?.tag || null;
        if (tag !== lastTag || !store.session) { resetWarPlans(store.session ? 'unloaded' : 'signedOut'); store.rules = null; }
        lastTag = tag;
    });
}

/** Our CWL wars come from /api/wars; /api/cwl only carries the other clans' wars. */
function joinCwl() {
    for (const season of store.cwl) {
        const ours = store.wars.filter(w => w.kind === 'cwl' && w.season === season.season);
        for (const w of ours) w.ours = true;
        season.wars = [...ours, ...(season.wars || []).filter(w => !w.ours)];
    }
}

export async function loadAll() {
    const keys = ['clan', 'wars', 'raids', 'cwl', 'history', 'status', 'memberDates', 'games', 'activity'];
    const paths = ['api/clan', 'api/wars', 'api/raids', 'api/cwl', 'api/history', 'api/status', 'api/members/dates', 'api/clan-games', 'api/activity'];
    // War plans need the session, so they load once it is known (in parallel with the rest).
    const sessionReq = loadSession().then(async (user) => {
        store.session = user;
        await loadWarPlans();
        return user;
    });
    const results = await Promise.allSettled(paths.map(getJSON));
    results.forEach((r, i) => {
        if (r.status === 'fulfilled') store[keys[i]] = r.value;
        else console.error(`Could not load ${paths[i]}`, r.reason);
    });
    store.session = await sessionReq;
    store.wars = [...(store.wars || [])].reverse();
    store.raids = store.raids || [];
    store.cwl = store.cwl || [];
    joinCwl();
    store.loaded = true;
    return store;
}

/** The signed-in user, or null (and updates store.auth). Never cached. */
export async function loadSession() {
    try {
        const res = await fetch('api/auth/me', { cache: 'no-store', credentials: 'same-origin' });
        if (!res.ok) return null;
        const data = await res.json();
        store.auth = {
            signIn: data.signIn !== false,
            discordUsername: data.discordUsername || null,
            link: data.link && !data.user ? { ...data.link, expiresAt: Date.now() + (data.link.expiresIn || 0) * 1000 } : null
        };
        return data.user || null;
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

/**
 * Asks the Worker to collect fresh data now (the header's sync button; at most once every 15
 * minutes for the whole site). Resolves { ok, status, data }: 202 with
 * { startedAt, nextSyncAt }, or 429 with { error, nextSyncAt }.
 */
export async function requestSync() {
    const r = await apiPost('api/sync');
    if (store.status && r.data?.nextSyncAt) store.status.nextSyncAt = r.data.nextSyncAt;
    if (r.ok && store.status) store.status.lastCollect = { startedAt: r.data.startedAt, finishedAt: null, steps: {}, manual: true };
    return r;
}

/** Just /api/status (the cheap poll while a sync runs). */
export async function loadStatus() {
    store.status = await getJSON('api/status');
    return store.status;
}

export const fetchMembersOn = (date) => getJSON(`api/members?date=${encodeURIComponent(date)}`);
export const fetchPlayer = (tag) => getJSON(`api/players/${encodeURIComponent(tag)}`);
export const fetchDonations = (from) => getJSON(from ? `api/donations?from=${encodeURIComponent(from)}` : 'api/donations');

/**
 * Saves a war plan (or the default rules, id 'defaults') as the signed-in user.
 * Plans send the updatedAt they were loaded with (expectedUpdatedAt); the
 * Worker answers 409 when someone else saved in between.
 * Throws with the Worker's message (and .status) on failure; on success updates the store.
 */
export async function saveWarPlan(id, body) {
    const payload = id === 'defaults' ? body : { ...body, expectedUpdatedAt: store.warPlans.plans[id]?.updatedAt ?? null };
    const res = await fetch(`api/war-plans/${encodeURIComponent(id)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Saving failed (${res.status})`), { status: res.status });
    if (id === 'defaults') store.warPlans.defaults = data;
    else store.warPlans.plans[id] = data;
    return data;
}

/* ---------------- Blacklist (Leaders and Co-Leaders only) ---------------- */

/** Roles that see and edit the blacklist (the Worker checks this too). */
export const canManageBlacklist = () => ['leader', 'coLeader'].includes(store.session?.role);

/** { entries, alerts } once loaded; null until then or when the user can't see it. */
store.blacklist = null;

async function blacklistRequest(method, path = '', body) {
    const res = await fetch(`api/blacklist${path}`, {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-Requested-With': 'fetch' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Something went wrong (${res.status}).`), { status: res.status });
    store.blacklist = data;
    window.dispatchEvent(new CustomEvent('blacklist-change'));
    return data;
}

/** Loads the blacklist and alerts (no-op for users who can't see it). */
export async function loadBlacklist() {
    if (!canManageBlacklist()) { store.blacklist = null; return null; }
    try { return await blacklistRequest('GET'); }
    catch (e) { console.error('Could not load the blacklist', e); return null; }
}
/** mode 'add' (a looked-up, found player not on the list yet) or 'edit' (the reason of an existing entry). */
export const saveBlacklistEntry = (tag, reason, mode = 'add') => blacklistRequest('PUT', `/${encodeURIComponent(tag)}`, { reason, mode });
export const removeBlacklistEntry = (tag) => blacklistRequest('DELETE', `/${encodeURIComponent(tag)}`);
export const markAlertHandled = (id) => blacklistRequest('POST', `/alerts/${encodeURIComponent(id)}/handled`);
/** Who a tag belongs to, from the Clash API: { tag, name, townHall, clan }. Throws with .status (404: no such player). */
export async function lookupPlayer(tag) {
    const res = await fetch(`api/blacklist/lookup/${encodeURIComponent(tag)}`, { credentials: 'same-origin', cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Lookup failed (${res.status}).`), { status: res.status });
    return data;
}
/** Alerts nobody has marked handled yet (what the bell counts). */
export const openAlerts = () => (store.blacklist?.alerts || []).filter(a => !a.handledAt);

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

/* ---------------- Clan rules (members read; Leaders and Co-Leaders change) ---------------- */

/** Roles that change the clan rules (the Worker checks this too). */
export const canEditRules = () => ['leader', 'coLeader'].includes(store.session?.role);

/** { config, webhook?, actions? } once loaded. */
store.rules = null;

async function rulesRequest(method, path = '', body) {
    const res = await fetch(`api/rules${path}`, {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-Requested-With': 'fetch' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
    return data;
}

export async function loadRules() {
    store.rules = await rulesRequest('GET');
    return store.rules;
}
export async function saveRules({ rules, reminders, bonus }) {
    const saved = await rulesRequest('PUT', '', { rules, reminders, bonus, expectedUpdatedAt: store.rules?.config?.updatedAt ?? null });
    store.rules.config = saved;
    return saved;
}
export async function saveWebhook(url) {
    store.rules.webhook = await rulesRequest('PUT', '/webhook', { url });
    return store.rules.webhook;
}
export const testWebhook = () => rulesRequest('POST', '/webhook/test', {});
export async function setRuleAction(key, status) {
    const r = await rulesRequest('POST', '/actions', { key, status });
    if (status) store.rules.actions[key] = r; else delete store.rules.actions[key];
    return r;
}
