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

import * as rules from './views/rules.js';
import * as more from './views/more.js';
import * as perfView from './views/performance.js';

/** Sidebar groups (desktop). Phones get the first four plus "More". */
const NAV = [
    { group: 'Clan', items: [
        { path: '', label: 'Overview', short: 'Overview', icon: icons.overview },
        { path: 'members', label: 'Members', short: 'Members', icon: icons.members },
        { path: 'performance', label: 'Performance', short: 'Perform.', icon: icons.activity },
        { path: 'wars', label: 'Wars', short: 'Wars', icon: icons.wars },
        { path: 'cwl', label: 'Clan War League', short: 'CWL', icon: icons.cwl },
        { path: 'raids', label: 'Raid Weekends', short: 'Raids', icon: icons.raids },
        { path: 'games', label: 'Clan Games', short: 'Games', icon: icons.games }
    ] },
    { group: 'Tools', items: [
        { path: 'reports', label: 'Reports', short: 'Reports', icon: icons.reports },
        { path: 'rules', label: 'Clan rules', short: 'Rules', icon: icons.rules },
        { path: 'blacklist', label: 'Blacklist', short: 'Blacklist', icon: icons.ban }
    ] }
];
export const NAV_ITEMS = NAV.flatMap(g => g.items);
const PHONE_NAV = ['', 'members', 'wars', 'cwl'];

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
        case 'blacklist': return { view: blacklist, section: 'blacklist' };
        case 'rules': return { view: rules, section: 'rules' };
        case 'performance': case 'activity': return { view: perfView, section: 'performance' };
        case 'more': return { view: more, section: 'more' };
        default: return { view: overview, section: '' };
    }
}

function renderNav(section) {
    const cur = (p) => p === section ? ' aria-current="page"' : '';
    const c = store.clan;
    // Desktop: a labelled sidebar with the clan at the top.
    document.querySelector('.siderail').innerHTML = `
        <a class="side-brand" href="#/" aria-label="Clan overview">
            <img src="${c ? esc(assetUrl(c.badgeUrls?.small)) : 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='}" alt="">
            <span><b>${esc(c?.name || 'Clan Stats')}</b>${c ? `<span>Level ${c.clanLevel} · ${(c.memberList || []).length} members</span>` : ''}</span>
        </a>
        ${NAV.map(g => `<div class="side-group"><p class="side-label">${g.group}</p>
            ${g.items.map(n => `<a href="#/${n.path}"${cur(n.path)}>${n.icon}<span>${n.label}</span></a>`).join('')}</div>`).join('')}`;
    // Phones: four sections and "More", which lists the rest.
    const inMore = !PHONE_NAV.includes(section);
    document.querySelector('.bottomnav').innerHTML = PHONE_NAV.map(p => NAV_ITEMS.find(n => n.path === p))
        .map(n => `<a href="#/${n.path}"${cur(n.path)}>${n.icon}<span>${n.short}</span></a>`).join('')
        + `<a href="#/more"${inMore ? ' aria-current="page"' : ''}>${icons.more}<span>More</span></a>`;
    const here = NAV_ITEMS.find(n => n.path === section);
    document.getElementById('crumb').innerHTML = here
        ? `<span>${esc(c?.name || 'Clan')}</span><span aria-hidden="true">/</span><b>${esc(here.label)}</b>`
        : `<span>${esc(c?.name || 'Clan')}</span>`;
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
    renderNav(route().section);
    updateFreshness();
}

const SYNC_LIMIT = 'at most once every 15 minutes';
let syncError = '';
let syncTimer = null;

const syncRunning = () => !!(store.status?.lastCollect && !store.status.lastCollect.finishedAt);
/** Milliseconds until the Worker allows another sync (0: now). */
const syncWait = () => Math.max(0, store.status?.nextSyncAt ? Date.parse(store.status.nextSyncAt) - Date.now() : 0);
const minutes = (ms) => { const m = Math.ceil(ms / 60000); return `${m} minute${m === 1 ? '' : 's'}`; };

/**
 * The status pill: how fresh the data is, and the sync button. Clicking it
 * fetches fresh data from Clash of Clans when a sync is allowed (at most once
 * every 15 minutes, site-wide); otherwise it re-reads the latest collected data.
 */
function updateFreshness() {
    const text = document.getElementById('freshness');
    const dot = document.getElementById('freshDot');
    const btn = document.getElementById('reloadBtn');
    const last = store.status?.lastSuccess;
    const err = collectError();
    const running = syncRunning();
    const wait = syncWait();
    clearTimeout(syncTimer);
    dot.className = 'dot';
    btn.classList.toggle('busy', running);
    if (running && !last) {
        text.textContent = 'Collecting first data…';
        dot.classList.add('stale');
    } else if (running) {
        text.textContent = 'Syncing…';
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
    let action;
    if (running) action = 'Fetching fresh data from Clash of Clans…';
    else if (wait > 0) {
        action = `Reload the latest data. Next sync with Clash of Clans in ${minutes(wait)} (${SYNC_LIMIT}).`;
        // Re-check when the cooldown ends (or each minute, for the countdown).
        syncTimer = setTimeout(updateFreshness, Math.min(wait, (wait % 60000) || 60000) + 250);
    } else action = `Sync now: fetch fresh data from Clash of Clans (${SYNC_LIMIT}).`;
    const problem = syncError ? `Last sync failed: ${syncError}. ` : err ? `Last update failed: ${err}. ` : '';
    btn.title = problem + action;
    btn.setAttribute('aria-label', `${text.textContent}. ${btn.title}`);
}

/** Re-reads everything the Worker has collected. */
async function refreshAll() {
    await Promise.all([loadAll(), loadBlacklist()]);
    renderHeader();
    render({ keepScroll: true });
}

async function reload() {
    const btn = document.getElementById('reloadBtn');
    if (syncRunning()) return;
    btn.disabled = true;
    try {
        // Only ask for a sync when the last known status allows one; the Worker has the final say.
        if (store.status && syncWait() === 0) {
            syncError = '';
            const r = await requestSync();
            if (r.ok) { updateFreshness(); waitForSync(); return; }
            if (r.status !== 429) syncError = r.data.error;
        }
        await refreshAll();
    } finally {
        btn.disabled = false;
    }
}

/** Polls /api/status while a collection runs, then reloads everything once it lands. */
function waitForSync(tries = 0) {
    setTimeout(async () => {
        try { await loadStatus(); } catch { /* keep polling */ }
        if (syncRunning() && tries < 60) { updateFreshness(); waitForSync(tries + 1); return; }
        await refreshAll();
    }, 4000);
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
    // A sync someone started is running: show the new data when it lands.
    if (store.clan && store.status?.lastCollect && !store.status.lastCollect.finishedAt) waitForSync();
}

boot();
