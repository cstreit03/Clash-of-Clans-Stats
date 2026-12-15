/**
 * Performance: every current member's results and participation over a period
 * (war, CWL, defence, Raid Weekends, Clan Games, donations, activity), with
 * flags for anything a leader may want to look at. Columns come in sets, or
 * any mix from the Columns menu (remembered per browser). Each row opens to
 * list every war the player was in, with the date and the attacks they missed.
 * Route: #/performance (#/activity still works).
 */
import { store } from '../store.js';
import { esc, thImg, roleNames, prefs, fmtSeason, fmtDay } from '../util.js';
import { mountTable, kpi, seg, chips, bindToggle, select, bindSelect, exportButtons, noDataMessage } from '../ui.js';
import { bindExports, exportExcel, exportPdf } from '../export.js';
import { activityReport, activityThrough, PERIODS, INACTIVE_OPTIONS } from '../activity.js';

const num = (n, d = 0) => n == null ? '—' : Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
const pctOf = (a, b) => b ? Math.round(a / b * 100) : null;
const pct = (x) => x == null ? '—' : `${Math.round(x * 100)}%`;
const dash = '<span class="muted">—</span>';
const resultText = { win: 'Won', loss: 'Lost', draw: 'Tie' };
const resultTone = { win: 'up', loss: 'down', draw: 'muted' };
const warName = (w) => w.kind === 'cwl' ? `CWL round ${w.round ?? ''}`.trim() : 'War';

function lastActiveCell(r, inactiveAfter) {
    if (r.daysSince == null) return '<span class="down">None seen</span>';
    const text = r.daysSince === 0 ? 'Today' : r.daysSince === 1 ? 'Yesterday' : `${r.daysSince} days ago`;
    const tone = r.daysSince >= inactiveAfter ? 'down' : r.daysSince >= Math.ceil(inactiveAfter / 2) ? 'warn-text' : '';
    return `<span class="${tone}" title="Last seen ${esc(r.lastActive)}">${text}</span>`;
}

const stripCell = (r) => `<span class="act-strip" aria-hidden="true">${r.strip.map(on => `<i class="${on == null ? 'na' : on ? 'on' : ''}"></i>`).join('')}</span>
    <span class="act-count">${r.activeDays}/${r.trackedDays}</span>`;

const fracCell = (x) => !x.avail ? dash : `${x.used}/${x.avail}${x.missed ? `<p class="act-sub down">${x.missed} missed</p>` : ''}`;

/**
 * Every column the page can show: group (for the Columns menu), label, value (sort and export),
 * render (cell HTML; plain value when missing), num (right-aligned, sorts high first).
 */
function columnDefs(state, gamesSeason) {
    return [
        // Activity
        { key: 'last', group: 'Activity', label: 'Last active', value: r => r.daysSince ?? 9999, out: r => r.lastActive || '', render: r => lastActiveCell(r, state.inactiveAfter) },
        { key: 'days', group: 'Activity', label: 'Days active', cardWide: true, value: r => r.activeDays / r.trackedDays, out: r => `${r.activeDays}/${r.trackedDays}`, render: stripCell },
        { key: 'joined', group: 'Activity', label: 'Joined', value: r => r.joined || '', out: r => r.joined || 'before tracking', render: r => r.joined ? fmtDay(r.joined) : '<span class="muted">before tracking</span>' },
        // War
        { key: 'wars', group: 'War', label: 'Wars', num: true, value: r => r.war.wars.length },
        { key: 'warAtk', group: 'War', label: 'War attacks', num: true, value: r => r.war.avail ? r.war.used / r.war.avail : null, out: r => r.war.avail ? `${r.war.used}/${r.war.avail}` : '', render: r => fracCell(r.war) },
        { key: 'warMissed', group: 'War', label: 'Missed', num: true, value: r => r.war.avail ? r.war.missed : null, render: r => !r.war.avail ? dash : r.war.missed ? `<span class="down">${r.war.missed}</span>` : '0' },
        { key: 'avgStars', group: 'War', label: 'Avg ★', title: 'Average stars per war attack', num: true, value: r => r.war.avgStars, render: r => num(r.war.avgStars, 2) },
        { key: 'triple', group: 'War', label: '3★ rate', num: true, value: r => r.war.tripleRate, render: r => pct(r.war.tripleRate) },
        { key: 'avgDest', group: 'War', label: 'Avg %', title: 'Average destruction per war attack', num: true, value: r => r.war.avgDest, render: r => r.war.avgDest == null ? dash : `${num(r.war.avgDest, 1)}%` },
        { key: 'updown', group: 'War', label: 'Up / down', title: 'War attacks on a higher / lower Town Hall', num: true, value: r => r.war.used ? r.war.up - r.war.down : null, out: r => r.war.used ? `+${r.war.up} / −${r.war.down}` : '', render: r => r.war.used ? `+${r.war.up} <span class="muted">/</span> −${r.war.down}` : dash },
        { key: 'lastMissed', group: 'War', label: 'Last missed', cardWide: true, value: r => r.lastMissed?.date || '', out: r => r.lastMissed ? `${r.lastMissed.date} ${warName(r.lastMissed)} vs ${r.lastMissed.opponent}` : '',
            render: r => r.lastMissed ? `<span class="down">${fmtDay(r.lastMissed.date)}</span><p class="act-sub muted">${esc(warName(r.lastMissed))} vs ${esc(r.lastMissed.opponent)}</p>` : dash },
        // CWL
        { key: 'cwlAtk', group: 'CWL', label: 'CWL attacks', num: true, value: r => r.cwl.avail ? r.cwl.used / r.cwl.avail : null, out: r => r.cwl.avail ? `${r.cwl.used}/${r.cwl.avail}` : '', render: r => fracCell(r.cwl) },
        { key: 'cwlStars', group: 'CWL', label: 'CWL ★', num: true, value: r => r.cwl.avail ? r.cwl.stars : null, render: r => r.cwl.avail ? num(r.cwl.stars) : dash },
        { key: 'cwlAvg', group: 'CWL', label: 'CWL avg ★', num: true, value: r => r.cwl.avgStars, render: r => num(r.cwl.avgStars, 2) },
        { key: 'cwlTriple', group: 'CWL', label: 'CWL 3★ rate', num: true, value: r => r.cwl.tripleRate, render: r => pct(r.cwl.tripleRate) },
        { key: 'cwlDest', group: 'CWL', label: 'CWL avg %', num: true, value: r => r.cwl.avgDest, render: r => r.cwl.avgDest == null ? dash : `${num(r.cwl.avgDest, 1)}%` },
        // Defence (war and CWL together)
        { key: 'defended', group: 'Defense', label: 'Times attacked', title: 'Wars and CWL rounds where an opponent attacked them', num: true, value: r => r.war.defended + r.cwl.defended },
        { key: 'allowed', group: 'Defense', label: 'Avg ★ allowed', title: 'Average stars of the best attack on their base (lower is better)', num: true,
            value: r => { const n = r.war.defended + r.cwl.defended; return n ? (r.war.allowed + r.cwl.allowed) / n : null; },
            render: r => { const n = r.war.defended + r.cwl.defended; return n ? num((r.war.allowed + r.cwl.allowed) / n, 2) : dash; } },
        // Raids
        { key: 'raidAtk', group: 'Raids', label: 'Raid attacks', num: true, value: r => r.raids.avail ? r.raids.used / r.raids.avail : null, out: r => r.raids.avail ? `${r.raids.used}/${r.raids.avail}` : '',
            render: r => !r.raids.avail ? dash : `${r.raids.used}/${r.raids.avail}${r.raids.skipped ? `<p class="act-sub down">skipped ${r.raids.skipped}</p>` : ''}` },
        { key: 'raidSkipped', group: 'Raids', label: 'Weekends skipped', num: true, value: r => r.raids.weekends ? r.raids.skipped : null, render: r => !r.raids.weekends ? dash : r.raids.skipped ? `<span class="down">${r.raids.skipped}</span>` : '0' },
        { key: 'loot', group: 'Raids', label: 'Capital loot', num: true, value: r => r.raids.weekends ? r.raids.loot : null, render: r => r.raids.weekends ? num(r.raids.loot) : dash },
        { key: 'lootPer', group: 'Raids', label: 'Loot / attack', num: true, value: r => r.raids.lootPerAttack, render: r => num(r.raids.lootPerAttack) },
        // Clan Games
        { key: 'games', group: 'Clan Games', label: 'Clan Games', num: true, title: gamesSeason ? `${fmtSeason(gamesSeason.season)}${gamesSeason.live ? ' (running)' : ''}` : '', value: r => r.games?.points ?? null,
            render: r => r.games ? `${num(r.games.points)}${r.games.live ? '<span class="muted lu-n"> so far</span>' : ''}` : dash },
        // Donations
        { key: 'donated', group: 'Donations', label: 'Donated', num: true, value: r => r.donated, render: r => num(r.donated) },
        { key: 'received', group: 'Donations', label: 'Received', num: true, value: r => r.received, render: r => num(r.received) },
        { key: 'ratio', group: 'Donations', label: 'Give ratio', title: 'Troops donated for each troop received', num: true, value: r => r.received ? r.donated / r.received : null, render: r => r.received ? num(r.donated / r.received, 2) : dash },
        // Player
        { key: 'th', group: 'Player', label: 'Town Hall', num: true, value: r => r.member.townHallLevel },
        { key: 'xp', group: 'Player', label: 'XP level', num: true, value: r => r.member.expLevel ?? null },
        { key: 'trophies', group: 'Player', label: 'Trophies', num: true, value: r => r.member.trophies ?? null, render: r => num(r.member.trophies) },
        { key: 'bb', group: 'Player', label: 'Builder trophies', num: true, value: r => r.member.builderBaseTrophies ?? null, render: r => num(r.member.builderBaseTrophies) },
        // Flags
        { key: 'flags', group: 'Player', label: 'Flags', className: 'wrap', value: r => r.flags.length, out: r => r.flags.map(f => f.label).join('; '),
            render: r => r.flags.length ? `<span class="act-flags">${r.flags.map(f => `<span class="badge ${f.tone}">${esc(f.label)}</span>`).join('')}</span>` : dash }
    ];
}

const SETS = [
    { value: 'overview', label: 'Overview', cols: ['last', 'days', 'warAtk', 'avgStars', 'cwlAtk', 'raidAtk', 'games', 'donated', 'flags'], sort: { key: 'last', dir: 'desc' } },
    { value: 'war', label: 'War', cols: ['wars', 'warAtk', 'warMissed', 'avgStars', 'triple', 'avgDest', 'updown', 'lastMissed'], sort: { key: 'avgStars', dir: 'desc' } },
    { value: 'cwl', label: 'CWL', cols: ['cwlAtk', 'cwlStars', 'cwlAvg', 'cwlTriple', 'cwlDest', 'lastMissed'], sort: { key: 'cwlStars', dir: 'desc' } },
    { value: 'defense', label: 'Defense', cols: ['th', 'defended', 'allowed'], sort: { key: 'allowed', dir: 'asc' } },
    { value: 'raids', label: 'Raids', cols: ['raidAtk', 'raidSkipped', 'loot', 'lootPer'], sort: { key: 'loot', dir: 'desc' } },
    { value: 'games', label: 'Clan Games', cols: ['games', 'last', 'flags'], sort: { key: 'games', dir: 'desc' } },
    { value: 'donations', label: 'Donations', cols: ['donated', 'received', 'ratio'], sort: { key: 'donated', dir: 'desc' } },
    { value: 'activity', label: 'Activity', cols: ['last', 'days', 'joined', 'flags'], sort: { key: 'last', dir: 'desc' } },
    { value: 'all', label: 'Everything', cols: null, sort: { key: 'last', dir: 'desc' } }
];

const state = {
    days: prefs.get('activityDays', 30),
    inactiveAfter: prefs.get('activityInactive', 7),
    show: 'all',
    set: prefs.get('perfSet', 'overview'),
    custom: prefs.get('perfCols', null)
};

/** The war list shown when a row is opened. */
function warDetail(r) {
    const wars = r.wars;
    const missedWars = wars.filter(w => w.used < w.apm);
    const list = state.onlyMissed ? missedWars : wars;
    const head = `<div class="perf-detail-head">
        <span>${missedWars.length ? `<b class="down">${missedWars.reduce((s, w) => s + w.apm - w.used, 0)} missed</b> in ${missedWars.length} of ${wars.length} war${wars.length === 1 ? '' : 's'}` : wars.length ? `<b class="up">No missed attacks</b> in ${wars.length} war${wars.length === 1 ? '' : 's'}` : 'Not in any war that ended in this period'}</span>
        ${r.lastActive ? `<span class="muted">Last active ${r.daysSince === 0 ? 'today' : fmtDay(r.lastActive)}</span>` : ''}
        ${r.raids.weekends ? `<span class="muted">Raids ${r.raids.used}/${r.raids.avail}${r.raids.skipped ? `, skipped ${r.raids.skipped}` : ''}</span>` : ''}
        ${wars.length ? `<label class="perf-only"><input type="checkbox" data-only-missed ${state.onlyMissed ? 'checked' : ''}> Only wars with missed attacks</label>` : ''}
    </div>`;
    if (!list.length) return head + (wars.length ? '<p class="muted perf-none">No missed attacks in this period.</p>' : '');
    return `${head}<table class="perf-wars">
        <caption class="sr-only">Wars ${esc(r.member.name)} was in</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Type</th><th scope="col">Opponent</th><th scope="col">Result</th><th scope="col" class="num">Used</th><th scope="col">Stars</th></tr></thead>
        <tbody>${list.map(w => `<tr>
            <td><a href="#/wars/${encodeURIComponent(w.id)}">${fmtDay(w.date)}</a></td>
            <td>${esc(warName(w))}</td>
            <td>${esc(w.opponent)}</td>
            <td class="${resultTone[w.result] || ''}">${resultText[w.result] || '—'} <span class="muted">${w.score[0]}–${w.score[1]}</span></td>
            <td class="num ${w.used === 0 ? 'down' : w.used < w.apm ? 'warn-text' : ''}">${w.used} of ${w.apm}</td>
            <td>${w.stars.length ? w.stars.map(s => `<span class="perf-stars" aria-label="${s} stars">${'★'.repeat(s)}<span class="muted">${'★'.repeat(3 - s)}</span></span>`).join(' ') : '<span class="muted">—</span>'}</td>
        </tr>`).join('')}</tbody></table>`;
}

/** The phone sheet's summary: three key numbers, then the wars they left attacks unused in. */
function playerSheet(r) {
    const frac = (x) => x.avail ? `${x.used} of ${x.avail}` : '—';
    const missed = r.wars.filter(w => w.used < w.apm);
    const last = r.daysSince == null ? 'no activity seen' : r.daysSince === 0 ? 'active today' : r.daysSince === 1 ? 'last active yesterday' : `last active ${r.daysSince} days ago`;
    return `<p class="tsheet-sub">${esc(roleNames[r.member.role] || '')} · TH${r.member.townHallLevel} · ${last}</p>
        <div class="tsheet-tiles">
            <div><span>War attacks</span><b>${frac(r.war)}</b></div>
            <div><span>Raid attacks</span><b>${frac(r.raids)}</b></div>
            <div><span>Clan Games</span><b>${r.games ? num(r.games.points) : '—'}</b></div>
        </div>
        <div class="tsheet-sec"><h3>Missed wars <span class="muted">· last ${state.days} days</span></h3>
            ${missed.length ? `<ul class="tsheet-wars">${missed.map(w => `<li><a href="#/wars/${encodeURIComponent(w.id)}">${fmtDay(w.date)} · ${w.kind === 'cwl' ? `CWL ${w.round ?? ''} ` : ''}vs ${esc(w.opponent)}</a><span class="miss">${w.used} of ${w.apm}</span></li>`).join('')}</ul>`
                : `<p class="muted">${r.wars.length ? `None: every attack used in ${r.wars.length} war${r.wars.length === 1 ? '' : 's'}.` : 'Not in any war that ended in this period.'}</p>`}
        </div>`;
}

export function render(root) {
    if (!store.clan) { root.innerHTML = `<h1 class="sr-only">Performance</h1>${noDataMessage()}`; return; }
    if (state.onlyMissed == null) state.onlyMissed = true;
    root.innerHTML = `
        <div class="page-head">
            <div><h1 class="page-title" tabindex="-1">Performance</h1></div>
            <div class="controls">
                ${seg('days', 'Period', PERIODS.map(d => ({ value: String(d), label: `${d} days` })), String(state.days))}
                ${select('inactive', 'Inactive after', INACTIVE_OPTIONS.map(d => ({ value: String(d), label: `Inactive after ${d} days` })), String(state.inactiveAfter), { hideLabel: true })}
                ${exportButtons()}
            </div>
        </div>
        <div class="stack">
            <div class="kpis" id="actKpis"></div>
            <section class="card" aria-labelledby="act-h">
                <div class="card-head"><div><h2 class="card-title" id="act-h">Members</h2>
                    <p class="card-sub" id="actSub"></p></div>
                    <div id="actShow"></div></div>
                <div class="perf-bar">
                    <div id="perfSets"></div>
                    <details class="col-picker" id="perfPicker"></details>
                </div>
                <div id="actTable"></div>
            </section>
            <section class="card"><div class="card-head"><h2 class="card-title">How “last active” is worked out</h2></div>
                <p class="note">Clash of Clans doesn't share when a player was last online, so this is an estimate from the site's daily snapshot of the clan. A member counts as active on a day when they donated, received troops (they asked for them), gained XP, played a Builder Base battle, or attacked in a war or Raid Weekend. Home village defences don't count, because they happen while the player is offline. Someone who only logs in to collect resources won't show up, so check before acting on it.</p>
            </section>
        </div>`;

    bindToggle(root, 'days', v => { state.days = Number(v); prefs.set('activityDays', state.days); draw(); });
    bindSelect(root, 'inactive', v => { state.inactiveAfter = Number(v); prefs.set('activityInactive', state.inactiveAfter); draw(); });

    let rows = [], defs = [], table = null;
    const visibleKeys = () => {
        const set = SETS.find(s => s.value === state.set);
        if (state.set === 'custom' && Array.isArray(state.custom)) return state.custom.filter(k => defs.some(d => d.key === k));
        return set?.cols || defs.map(d => d.key);
    };

    const drawSets = () => {
        const el = root.querySelector('#perfSets');
        el.innerHTML = chips('perfSet', 'Column set', SETS.map(s => ({ value: s.value, label: s.label })), state.set);
        bindToggle(el, 'perfSet', v => { state.set = v; prefs.set('perfSet', v); drawPicker(); drawTable(true); });
    };

    const drawPicker = () => {
        const el = root.querySelector('#perfPicker');
        const on = new Set(visibleKeys());
        const groups = [...new Set(defs.map(d => d.group))];
        const wasOpen = el.open;
        el.innerHTML = `<summary class="btn">Columns <span class="muted">· ${on.size} of ${defs.length}</span></summary>
            <div class="col-picker-menu" role="group" aria-label="Columns to show">
                ${groups.map(g => `<fieldset><legend>${esc(g)}</legend>${defs.filter(d => d.group === g).map(d =>
                    `<label><input type="checkbox" value="${d.key}" ${on.has(d.key) ? 'checked' : ''}> ${esc(d.label)}</label>`).join('')}</fieldset>`).join('')}
            </div>`;
        el.open = wasOpen;
    };
    root.querySelector('#perfPicker').addEventListener('change', (e) => {
        if (!e.target.matches('input[type=checkbox]')) return;
        const checked = [...root.querySelectorAll('#perfPicker input:checked')].map(i => i.value);
        state.set = 'custom'; state.custom = checked;
        prefs.set('perfSet', 'custom'); prefs.set('perfCols', checked);
        root.querySelectorAll('#perfSets [aria-pressed]').forEach(b => b.setAttribute('aria-pressed', 'false'));
        root.querySelector('#perfPicker summary .muted').textContent = `· ${checked.length} of ${defs.length}`;
        drawTable(false);
    });
    // Close the menu on a click elsewhere or Escape.
    const closePicker = (e) => {
        const el = root.querySelector('#perfPicker');
        if (!el?.isConnected) { document.removeEventListener('click', closePicker); document.removeEventListener('keydown', closePicker); return; }
        if (!el.open) return;
        if (e.type === 'keydown' ? e.key === 'Escape' : !el.contains(e.target)) { el.open = false; if (e.type === 'keydown') el.querySelector('summary').focus(); }
    };
    document.addEventListener('click', closePicker);
    document.addEventListener('keydown', closePicker);

    // "Only wars with missed attacks" inside an opened row.
    root.querySelector('#actTable').addEventListener('change', (e) => {
        if (!e.target.matches('[data-only-missed]')) return;
        state.onlyMissed = e.target.checked;
        drawTable(false);
    });

    const draw = () => {
        rows = activityReport(state.days, { inactiveAfter: state.inactiveAfter });
        defs = columnDefs(state, rows.find(r => r.games)?.games);
        const through = activityThrough();
        const activeToday = rows.filter(r => r.daysSince === 0).length;
        const inactive = rows.filter(r => r.flags.some(f => f.key === 'inactive')).length;
        const war = rows.reduce((a, r) => ({ used: a.used + r.war.used, avail: a.avail + r.war.avail, stars: a.stars + r.war.stars, triples: a.triples + r.war.triples }), { used: 0, avail: 0, stars: 0, triples: 0 });
        const raid = rows.reduce((a, r) => ({ used: a.used + r.raids.used, avail: a.avail + r.raids.avail }), { used: 0, avail: 0 });
        root.querySelector('#actKpis').innerHTML = `
            ${kpi('War attacks used', war.avail ? `${pctOf(war.used, war.avail)}%` : '—', war.avail ? `${num(war.avail - war.used)} missed of ${num(war.avail)}` : `no wars ended in ${state.days} days`, war.avail && war.used < war.avail ? 'down' : '')}
            ${kpi('Avg stars per attack', war.used ? num(war.stars / war.used, 2) : '—', war.used ? `${pctOf(war.triples, war.used)}% three-stars` : 'no war attacks yet')}
            ${kpi('Raid attacks used', raid.avail ? `${pctOf(raid.used, raid.avail)}%` : '—', raid.avail ? `${num(raid.used)} of ${num(raid.avail)}` : `no Raid Weekend in ${state.days} days`)}
            ${kpi(`Inactive ${state.inactiveAfter}+ days`, inactive, `${activeToday} of ${rows.length} active on ${esc(through)}`, inactive ? 'down' : 'up')}`;

        const flagged = rows.filter(r => r.flags.length).length;
        const showEl = root.querySelector('#actShow');
        showEl.innerHTML = seg('show', 'Show', [{ value: 'all', label: 'Everyone' }, { value: 'flagged', label: `Needs a look (${flagged})` }, { value: 'inactive', label: `Inactive (${inactive})` }], state.show);
        bindToggle(showEl, 'show', v => { state.show = v; drawTable(false); });
        drawSets();
        drawPicker();
        drawTable(true);
    };

    let sort = null;
    const drawTable = (resetSort) => {
        const list = state.show === 'flagged' ? rows.filter(r => r.flags.length)
            : state.show === 'inactive' ? rows.filter(r => r.flags.some(f => f.key === 'inactive')) : rows;
        const keys = visibleKeys();
        const cols = [
            { key: 'name', label: 'Player', sticky: true, value: r => r.member.name,
                phoneTitle: r => `<span class="cell-player"><img src="${thImg(r.member.townHallLevel)}" alt="TH${r.member.townHallLevel}"><span class="min-w-0"><b>${esc(r.member.name)}</b><small>${roleNames[r.member.role] || ''}</small></span></span>`,
                render: r => `<div class="cell-player"><img src="${thImg(r.member.townHallLevel)}" alt="TH${r.member.townHallLevel}" title="TH${r.member.townHallLevel}"><div class="min-w-0"><a href="#/members/${encodeURIComponent(r.member.tag.slice(1))}" title="${esc(r.member.name)}">${esc(r.member.name)}</a><p class="act-role">${roleNames[r.member.role] || ''}</p></div></div>` },
            ...keys.map(k => defs.find(d => d.key === k)).filter(Boolean)
        ];
        if (resetSort || !sort || !cols.some(c => c.key === sort.key)) {
            const preset = SETS.find(s => s.value === state.set)?.sort;
            sort = preset && cols.some(c => c.key === preset.key) ? preset : cols.some(c => c.key === 'last') ? { key: 'last', dir: 'desc' } : { key: 'name', dir: 'asc' };
        }
        root.querySelector('#actSub').textContent = `Last ${state.days} days. Open a player to see every war they were in.`;
        // Keep the rows the reader opened, and their sort, when the columns change.
        const open = table?.openIds?.() || [];
        table = mountTable(root.querySelector('#actTable'), {
            caption: 'Member performance', limit: 50, noun: 'members', sort,
            rowClass: r => r.flags.some(f => f.key === 'inactive') ? 'act-inactive' : '',
            detail: { id: r => r.member.tag, label: r => r.member.name, render: warDetail, sheet: playerSheet, open },
            onSort: s => { sort = s; },
            columns: cols,
            rows: list
        });
    };
    draw();

    const exportCols = () => defs;
    const header = () => ['Player', 'Tag', 'Role', ...exportCols().map(d => d.label)];
    const cell = (d, r) => { const v = d.out ? d.out(r) : d.value(r); return v == null ? '' : typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v; };
    const body = () => rows.map(r => [r.member.name, r.member.tag, roleNames[r.member.role] || '', ...exportCols().map(d => cell(d, r))]);
    const missedHeader = ['Player', 'Tag', 'Date', 'Type', 'Opponent', 'Result', 'Attacks used', 'Attacks available'];
    const missedBody = () => rows.flatMap(r => r.wars.filter(w => w.used < w.apm).map(w => [r.member.name, r.member.tag, w.date, warName(w), w.opponent, resultText[w.result] || '', w.used, w.apm]));
    const pdfKeys = () => visibleKeys().filter(k => k !== 'days');
    bindExports(root, {
        xlsx: () => exportExcel(`Member performance ${activityThrough()}`, [
            { name: 'Performance', header: header(), body: body() },
            { name: 'Missed attacks', header: missedHeader, body: missedBody() }
        ]),
        // The PDF has the columns on screen (a page can't fit all of them).
        pdf: () => {
            const ds = pdfKeys().map(k => defs.find(d => d.key === k)).filter(Boolean);
            exportPdf('Member performance', `Last ${state.days} days to ${activityThrough()}`, [
                { title: 'Members', header: ['Player', ...ds.map(d => d.label)], body: rows.map(r => [r.member.name, ...ds.map(d => cell(d, r))]) },
                { title: 'Missed attacks', header: missedHeader.filter(h => h !== 'Tag'), body: missedBody().map(x => [x[0], ...x.slice(2)]) }
            ]);
        }
    });
}
