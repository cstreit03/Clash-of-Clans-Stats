/**
 * App shell: navigation, routing, theme and data freshness.
 * Routes are hash-based (#/wars/war_2026...) so the static site needs no server routing.
 */
import { store, loadAll, loadStatus, requestSync, collectError, canManageBlacklist, loadBlacklist, openAlerts, markAlertHandled } from './store.js';
import { icons, timeAgo, prefs, esc, roleNames, assetUrl, safeDecode } from './util.js';
import { destroyCharts } from './charts.js';
import * as overview from './views/overview.js';
import * as members from './views/members.js';
import * as player from './views/player.js';
import * as wars from './views/wars.js';
import * as war from './views/war.js';
import * as cwl from './views/cwl.js';
import * as raids from './views/raids.js';
import * as games from './views/games.js';
import * as reports from './views/reports.js';
import * as account from './views/account.js';
import * as blacklist from './views/blacklist.js';

const NAV = [
    { path: '', label: 'Overview', icon: icons.overview },
    { path: 'members', label: 'Members', icon: icons.members },
    { path: 'wars', label: 'Wars', icon: icons.wars },
    { path: 'cwl', label: 'CWL', icon: icons.cwl },
    { path: 'raids', label: 'Raids', icon: icons.raids },
    { path: 'games', label: 'Games', icon: icons.games },
    { path: 'reports', label: 'Reports', icon: icons.reports }
];

function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(safeDecode);
    const [section = '', a, b] = parts;
    switch (section) {
        case 'members': return a ? { view: player, section, params: { tag: `#${a}` } } : { view: members, section };
        // CWL war pages belong to the CWL tab in the navigation.
        case 'wars': return a ? { view: war, section: a.startsWith('cwl_') ? 'cwl' : section, params: { id: a } } : { view: wars, section };
        case 'cwl': return { view: cwl, section, params: { season: a, tab: b } };
        case 'raids': return { view: raids, section, params: { start: a } };
        case 'games': return { view: games, section, params: { season: a } };
        case 'reports': return { view: reports, section, params: { id: a, arg: b } };
        case 'account': return { view: account, section, params: { mode: a, arg: b } };
        // Leaders' tool, filed under Members in the navigation.
        case 'blacklist': return { view: blacklist, section: 'members' };
        default: return { view: overview, section: '' };
    }
}

function renderNav(section) {
    // Desktop: the side rail; phones: the bottom bar. Same links, icon over label.
    const links = NAV.map(n => `<a href="#/${n.path}" ${n.path === section ? 'aria-current="page"' : ''}>${n.icon}<span>${n.label}</span></a>`).join('');
    document.querySelector('.siderail').innerHTML = links;
    document.querySelector('.bottomnav').innerHTML = links;
}

let cleanup = null;
let lastSection = null;

function render({ keepScroll = false } = {}) {
    const { view, section, params } = route();
    // Signing in brings you back to the page you were on.
    if (section !== 'account') store.returnTo = location.hash || '#/';
    const main = document.getElementById('main');
    cleanup?.();
    cleanup = null;
    destroyCharts();
    renderNav(section);
    cleanup = view.render(main, params || {}) || null;
    if (!keepScroll) window.scrollTo(0, 0);
    // Move focus to the new page heading only on real navigation, not first load.
    if (lastSection !== null && !keepScroll) main.querySelector('h1')?.focus({ preventScroll: true });
    lastSection = section;
}

function renderHeader() {
    renderAccount();
    const c = store.clan;
    if (c) {
        document.getElementById('clanName').textContent = c.name;
        document.getElementById('clanSub').textContent = `${c.tag} · Level ${c.clanLevel} · ${(c.memberList || []).length} members`;
        const badge = document.getElementById('clanBadge');
        badge.src = assetUrl(c.badgeUrls?.small);
        badge.alt = '';
    }
    updateFreshness();
}

function updateFreshness() {
    const text = document.getElementById('freshness');
    const dot = document.getElementById('freshDot');
    const btn = document.getElementById('reloadBtn');
    const last = store.status?.lastSuccess;
    const err = collectError();
    const collecting = store.status?.lastCollect && !store.status.lastCollect.finishedAt;
    dot.className = 'dot';
    if (collecting && !last) {
        text.textContent = 'Collecting first data…';
        dot.classList.add('stale');
    } else if (err && !last) {
        text.textContent = 'Update failed';
        dot.classList.add('error');
    } else if (!last) {
        text.textContent = 'Waiting for first update';
        dot.classList.add('stale');
    } else {
        text.textContent = `Updated ${timeAgo(last)}`;
        if (Date.now() - Date.parse(last) > 2 * 3600000) dot.classList.add('stale');
    }
    btn.title = err ? `Last update failed: ${err}` : 'Reload the latest data (collected hourly)';
    btn.setAttribute('aria-label', `${text.textContent}. Reload data`);
    updateSyncButton();
}

const SYNC_LIMIT = 'Sync limit: once every 15 minutes';
let syncError = '';
let syncTimer = null;

/** "Sync now": disabled while a collection runs and until the 15-minute cooldown ends. */
function updateSyncButton() {
    const btn = document.getElementById('syncBtn');
    const label = document.getElementById('syncLabel');
    const s = store.status;
    const running = !!(s?.lastCollect && !s.lastCollect.finishedAt);
    const wait = s?.nextSyncAt ? Date.parse(s.nextSyncAt) - Date.now() : 0;
    clearTimeout(syncTimer);
    btn.classList.toggle('busy', running);
    if (!s) {
        btn.disabled = true;
        label.textContent = 'Sync now';
        btn.title = 'Fetch fresh data from Clash of Clans now';
    } else if (running) {
        btn.disabled = true;
        label.textContent = 'Syncing…';
        btn.title = 'Fetching fresh data from Clash of Clans…';
    } else if (wait > 0) {
        const mins = Math.ceil(wait / 60000);
        btn.disabled = true;
        label.textContent = `Sync in ${mins}m`;
        btn.title = `Synced recently. ${SYNC_LIMIT}; available again in ${mins} minute${mins === 1 ? '' : 's'}.`;
        // Re-check when the next whole minute (or the cooldown) is up.
        syncTimer = setTimeout(updateSyncButton, Math.min(wait, (wait % 60000) || 60000) + 250);
    } else {
        btn.disabled = false;
        label.textContent = 'Sync now';
        btn.title = syncError ? `Last sync failed: ${syncError}` : `Fetch fresh data from Clash of Clans now. ${SYNC_LIMIT}.`;
    }
    btn.setAttribute('aria-label', btn.disabled ? `${label.textContent}. ${btn.title}` : `Sync now. ${SYNC_LIMIT}.`);
}

async function sync() {
    const btn = document.getElementById('syncBtn');
    btn.disabled = true;
    syncError = '';
    const r = await requestSync();
    if (!r.ok && r.status !== 429) syncError = r.data.error;
    if (!r.ok && r.status === 429 && !r.data.nextSyncAt) await loadStatus().catch(() => {});
    updateSyncButton();
    if (r.ok) waitForSync();
}

/** Polls /api/status while a collection runs, then reloads everything once it lands. */
function waitForSync(tries = 0) {
    setTimeout(async () => {
        try { await loadStatus(); } catch { /* keep polling */ }
        const running = store.status?.lastCollect && !store.status.lastCollect.finishedAt;
        if (running && tries < 60) { updateSyncButton(); waitForSync(tries + 1); return; }
        await loadAll();
        renderHeader();
        render({ keepScroll: true });
    }, 4000);
}

async function reload() {
    const btn = document.getElementById('reloadBtn');
    btn.disabled = true;
    try {
        await Promise.all([loadAll(), loadBlacklist()]);
        renderHeader();
        render({ keepScroll: true });
    } finally {
        btn.disabled = false;
    }
}

function currentTheme() {
    return document.documentElement.dataset.theme
        || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

/** Header account control: "Sign in", or the user's name + role with a menu to sign out. */
function renderAccount() {
    const el = document.getElementById('account');
    const s = store.session;
    if (!s) {
        el.innerHTML = `<a class="btn account-btn" href="#/account">${icons.user}<span class="account-label">Sign in</span></a>`;
        return;
    }
    const role = s.role ? roleNames[s.role] || s.role : 'Not in the clan';
    // A fresh wrapper per render, so listeners never pile up on #account.
    el.innerHTML = `<div class="account-wrap">
        <button type="button" class="btn account-btn" id="accountBtn" aria-expanded="false" aria-controls="accountMenu"
            aria-label="Account: ${esc(s.name)}, ${esc(role)}">
            ${icons.user}<span class="account-label"><span class="account-name">${esc(s.name)}</span><span class="account-role">${esc(role)}</span></span>
        </button>
        <div class="account-menu" id="accountMenu" hidden>
            <p class="account-who"><b>${esc(s.name)}</b><span>${esc(s.tag)} · ${esc(role)}</span></p>
            <a href="#/account" class="account-item">Your account</a>
            <button type="button" class="account-item" id="signOutMenu">Sign out</button>
        </div></div>`;
    const wrap = el.firstElementChild;
    const btn = el.querySelector('#accountBtn');
    const menu = el.querySelector('#accountMenu');
    const setOpen = (open, focusBtn = false) => {
        menu.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        if (open) menu.querySelector('.account-item').focus();
        else if (focusBtn) btn.focus();
    };
    btn.addEventListener('click', () => setOpen(menu.hidden));
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); setOpen(false, true); } });
    wrap.addEventListener('focusout', (e) => { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) setOpen(false); });
    el.querySelector('#signOutMenu').addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        await account.signOut();
    });
}

/**
 * The alerts bell (Leaders and Co-Leaders only): a count of blacklisted players
 * seen in the clan that nobody has marked handled, and a menu listing them.
 */
function renderAlerts() {
    const el = document.getElementById('alerts');
    if (!canManageBlacklist()) { el.innerHTML = ''; return; }
    const open = openAlerts();
    const prev = document.getElementById('alertsMenu');
    const wasOpen = !!prev && !prev.hidden;
    const label = open.length ? `${open.length} alert${open.length === 1 ? '' : 's'}: blacklisted player${open.length === 1 ? '' : 's'} in the clan` : 'No alerts';
    el.innerHTML = `<div class="alerts-wrap">
        <button type="button" class="icon-btn alerts-btn${open.length ? ' has-alerts' : ''}" id="alertsBtn" aria-expanded="false" aria-controls="alertsMenu" aria-label="${esc(label)}" title="${esc(label)}">
            ${icons.bell}${open.length ? `<span class="alerts-count" aria-hidden="true">${open.length > 9 ? '9+' : open.length}</span>` : ''}
        </button>
        <div class="account-menu alerts-menu" id="alertsMenu" hidden>
            <p class="alerts-head"><b>Alerts</b><a href="#/blacklist">Blacklist</a></p>
            ${open.length ? open.map(a => blacklist.alertHtml(a, { compact: true })).join('') : '<p class="alerts-empty">No blacklisted players have joined.</p>'}
        </div></div>`;
    const wrap = el.firstElementChild, btn = el.querySelector('#alertsBtn'), menu = el.querySelector('#alertsMenu');
    const setOpen = (o, focusBtn = false) => {
        menu.hidden = !o;
        btn.setAttribute('aria-expanded', String(o));
        if (o) menu.querySelector('a, button')?.focus();
        else if (focusBtn) btn.focus();
    };
    if (wasOpen) { menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); }
    btn.addEventListener('click', () => setOpen(menu.hidden));
    menu.addEventListener('click', async (e) => {
        if (e.target.closest('a')) { setOpen(false); return; }
        const h = e.target.closest('[data-handle]');
        if (!h) return;
        h.disabled = true;
        try { await markAlertHandled(h.dataset.handle); }
        catch (err) { h.disabled = false; h.textContent = 'Retry'; h.title = err.message; }
    });
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); setOpen(false, true); } });
    wrap.addEventListener('focusout', (e) => { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) setOpen(false); });
}

function renderThemeButton() {
    const btn = document.getElementById('themeBtn');
    const dark = currentTheme() === 'dark';
    btn.innerHTML = dark ? icons.sun : icons.moon;
    btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
}

let bootstrapChecks = 0;

async function boot() {
    document.getElementById('reloadIcon').innerHTML = icons.reload;
    document.getElementById('reloadBtn').addEventListener('click', reload);
    document.getElementById('syncIcon').innerHTML = icons.sync;
    document.getElementById('syncBtn').addEventListener('click', sync);
    document.getElementById('themeBtn').addEventListener('click', () => {
        const next = currentTheme() === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        prefs.set('theme', next);
        renderThemeButton();
        render({ keepScroll: true });
    });
    renderThemeButton();
    renderNav(route().section);
    document.addEventListener('click', (e) => {
        const alerts = document.getElementById('alertsMenu');
        if (alerts && !alerts.hidden && !e.target.closest('#alerts')) {
            alerts.hidden = true;
            document.getElementById('alertsBtn')?.setAttribute('aria-expanded', 'false');
        }
        const menu = document.getElementById('accountMenu');
        if (menu && !menu.hidden && !e.target.closest('#account')) {
            menu.hidden = true;
            document.getElementById('accountBtn')?.setAttribute('aria-expanded', 'false');
        }
    });
    window.addEventListener('blacklist-change', renderAlerts);
    window.addEventListener('session-change', (e) => {
        renderAccount();
        renderAlerts();
        loadBlacklist();
        if (e.detail?.rerender) render({ keepScroll: true });
    });
    document.getElementById('main').innerHTML = '<div class="kpis"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';

    await loadAll();
    renderHeader();
    render({ keepScroll: true });
    window.addEventListener('hashchange', () => render());
    setInterval(updateFreshness, 60000);
    // Leaders' alerts: now, every 5 minutes while the tab is open, and when it comes back into view.
    loadBlacklist();
    setInterval(() => { if (!document.hidden) loadBlacklist(); }, 5 * 60_000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loadBlacklist(); });

    // A brand-new deployment collects its first data in the background; re-check until it lands.
    const poll = async () => {
        if (store.clan || bootstrapChecks++ > 12) return;
        if (!store.status?.lastCollect || store.status.lastCollect.finishedAt) return;
        setTimeout(async () => { await loadAll(); renderHeader(); render({ keepScroll: true }); poll(); }, 5000);
    };
    poll();
    // Someone's "Sync now" is running: show the new data when it lands.
    if (store.clan && store.status?.lastCollect && !store.status.lastCollect.finishedAt) waitForSync();
}

boot();
