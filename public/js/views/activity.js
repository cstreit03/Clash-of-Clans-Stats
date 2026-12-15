/**
 * Activity: every current member's last activity and how much they take part
 * (war, CWL, Raid Weekends, Clan Games, donations) over a period, with flags
 * for anything a leader may want to look at. Route: #/activity
 */
import { store } from '../store.js';
import { esc, thImg, roleNames, prefs, fmtSeason } from '../util.js';
import { mountTable, kpi, seg, bindToggle, select, bindSelect, exportButtons, noDataMessage } from '../ui.js';
import { bindExports, exportExcel, exportPdf } from '../export.js';
import { activityReport, activityThrough, PERIODS, INACTIVE_OPTIONS } from '../activity.js';

const state = { days: prefs.get('activityDays', 30), inactiveAfter: prefs.get('activityInactive', 7), show: 'all' };
const num = (n) => n.toLocaleString();
const pctOf = (a, b) => b ? Math.round(a / b * 100) : null;

function lastActiveCell(r, inactiveAfter) {
    if (r.daysSince == null) return '<span class="down">None seen</span>';
    const text = r.daysSince === 0 ? 'Today' : r.daysSince === 1 ? 'Yesterday' : `${r.daysSince} days ago`;
    const tone = r.daysSince >= inactiveAfter ? 'down' : r.daysSince >= Math.ceil(inactiveAfter / 2) ? 'warn-text' : '';
    return `<span class="${tone}" title="Last seen ${esc(r.lastActive)}">${text}</span>`;
}

const stripCell = (r) => `<span class="act-strip" aria-hidden="true">${r.strip.map(on => `<i class="${on == null ? 'na' : on ? 'on' : ''}"></i>`).join('')}</span>
    <span class="act-count">${r.activeDays}/${r.trackedDays}</span>`;

const fracCell = (x, { missedLabel = 'missed' } = {}) => !x.avail ? '<span class="muted">—</span>'
    : `${x.used}/${x.avail}${x.missed ? `<p class="act-sub down">${x.missed} ${missedLabel}</p>` : ''}`;

export function render(root) {
    if (!store.clan) { root.innerHTML = `<h1 class="sr-only">Activity</h1>${noDataMessage()}`; return; }
    root.innerHTML = `
        <div class="page-head">
            <div><h1 class="page-title" tabindex="-1">Activity</h1></div>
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
                <div id="actTable"></div>
            </section>
            <section class="card"><div class="card-head"><h2 class="card-title">How “last active” is worked out</h2></div>
                <p class="note">Clash of Clans doesn't share when a player was last online, so this is an estimate from the site's daily snapshot of the clan. A member counts as active on a day when they donated, received troops (they asked for them), gained XP, played a Builder Base battle, or attacked in a war or Raid Weekend. Home village defences don't count, because they happen while the player is offline. Someone who only logs in to collect resources won't show up, so check before acting on it.</p>
            </section>
        </div>`;

    bindToggle(root, 'days', v => { state.days = Number(v); prefs.set('activityDays', state.days); draw(); });
    bindSelect(root, 'inactive', v => { state.inactiveAfter = Number(v); prefs.set('activityInactive', state.inactiveAfter); draw(); });

    let rows = [];
    const draw = () => {
        rows = activityReport(state.days, { inactiveAfter: state.inactiveAfter });
        const through = activityThrough();
        const activeToday = rows.filter(r => r.daysSince === 0).length;
        const inactive = rows.filter(r => r.flags.some(f => f.key === 'inactive')).length;
        const sum = (k) => rows.reduce((a, r) => ({ used: a.used + r[k].used, avail: a.avail + r[k].avail }), { used: 0, avail: 0 });
        const war = sum('war'), raid = sum('raids');
        root.querySelector('#actKpis').innerHTML = `
            ${kpi('Active today', `${activeToday}<span class="muted" style="font-size:16px;font-weight:500"> / ${rows.length}</span>`, `as of ${esc(through)}`)}
            ${kpi(`Inactive ${state.inactiveAfter}+ days`, inactive, inactive ? 'flagged below' : 'everyone has been on', inactive ? 'down' : 'up')}
            ${kpi('War attacks used', war.avail ? `${pctOf(war.used, war.avail)}%` : '—', war.avail ? `${num(war.used)} of ${num(war.avail)} · last ${state.days} days` : `no wars ended in ${state.days} days`)}
            ${kpi('Raid attacks used', raid.avail ? `${pctOf(raid.used, raid.avail)}%` : '—', raid.avail ? `${num(raid.used)} of ${num(raid.avail)} · last ${state.days} days` : `no Raid Weekend in ${state.days} days`)}`;

        const flagged = rows.filter(r => r.flags.length).length;
        const showEl = root.querySelector('#actShow');
        showEl.innerHTML = seg('show', 'Show', [{ value: 'all', label: 'Everyone' }, { value: 'flagged', label: `Needs a look (${flagged})` }, { value: 'inactive', label: `Inactive (${inactive})` }], state.show);
        bindToggle(showEl, 'show', v => { state.show = v; drawTable(); });
        drawTable();
    };

    const drawTable = () => {
        const list = state.show === 'flagged' ? rows.filter(r => r.flags.length)
            : state.show === 'inactive' ? rows.filter(r => r.flags.some(f => f.key === 'inactive')) : rows;
        const gamesSeason = rows.find(r => r.games)?.games;
        root.querySelector('#actSub').textContent = `Last ${state.days} days. Sort any column; the strip shows each day (newest on the right).`;
        mountTable(root.querySelector('#actTable'), {
            caption: 'Member activity', limit: 50, noun: 'members',
            sort: { key: 'last', dir: 'desc' },
            rowClass: r => r.flags.some(f => f.key === 'inactive') ? 'act-inactive' : '',
            columns: [
                { key: 'name', label: 'Player', sticky: true, value: r => r.member.name, render: r => `<div class="cell-player"><img src="${thImg(r.member.townHallLevel)}" alt="TH${r.member.townHallLevel}" title="TH${r.member.townHallLevel}"><div class="min-w-0"><a href="#/members/${encodeURIComponent(r.member.tag.slice(1))}" title="${esc(r.member.name)}">${esc(r.member.name)}</a><p class="act-role">${roleNames[r.member.role] || ''}</p></div></div>` },
                // Sorting "descending" puts the longest-inactive first.
                { key: 'last', label: 'Last active', value: r => r.daysSince ?? 9999, render: r => lastActiveCell(r, state.inactiveAfter) },
                { key: 'days', label: 'Days active', value: r => r.activeDays / r.trackedDays, render: stripCell },
                { key: 'war', label: 'War attacks', num: true, value: r => r.war.avail ? r.war.used / r.war.avail : null, render: r => fracCell(r.war) },
                { key: 'cwl', label: 'CWL', num: true, value: r => r.cwl.avail ? r.cwl.used / r.cwl.avail : null, render: r => fracCell(r.cwl) },
                { key: 'raids', label: 'Raids', num: true, value: r => r.raids.avail ? r.raids.used / r.raids.avail : null, render: r => !r.raids.avail ? '<span class="muted">—</span>' : `${r.raids.used}/${r.raids.avail}${r.raids.skipped ? `<p class="act-sub down">skipped ${r.raids.skipped}</p>` : ''}` },
                { key: 'games', label: 'Clan Games', num: true, title: gamesSeason ? `${fmtSeason(gamesSeason.season)}${gamesSeason.live ? ' (running)' : ''}` : '', value: r => r.games?.points ?? null, render: r => r.games ? `${num(r.games.points)}${r.games.live ? '<span class="muted lu-n"> so far</span>' : ''}` : '<span class="muted">—</span>' },
                { key: 'donated', label: 'Donated / got', num: true, title: 'Troops donated / troops received', value: r => r.donated, render: r => `${num(r.donated)}<span class="muted"> / ${num(r.received)}</span>` },
                { key: 'flags', label: 'Flags', className: 'wrap', value: r => r.flags.length, render: r => r.flags.length ? `<span class="act-flags">${r.flags.map(f => `<span class="badge ${f.tone}">${esc(f.label)}</span>`).join('')}</span>` : '<span class="muted">—</span>' }
            ],
            rows: list
        });
    };
    draw();

    const header = ['Player', 'Tag', 'Role', 'Town Hall', 'Last active', 'Days since', 'Active days', 'Days tracked', 'War attacks used', 'War attacks available', 'CWL attacks used', 'CWL attacks available', 'Raid attacks used', 'Raid attacks available', 'Raid weekends skipped', 'Clan Games points', 'Donated', 'Received', 'Flags'];
    const body = () => rows.map(r => [r.member.name, r.member.tag, roleNames[r.member.role] || '', r.member.townHallLevel, r.lastActive || '', r.daysSince ?? '', r.activeDays, r.trackedDays,
        r.war.used, r.war.avail, r.cwl.used, r.cwl.avail, r.raids.used, r.raids.avail, r.raids.skipped, r.games?.points ?? '', r.donated, r.received, r.flags.map(f => f.label).join('; ')]);
    bindExports(root, {
        xlsx: () => exportExcel(`Member activity ${activityThrough()}`, [{ name: 'Activity', header, body: body() }]),
        pdf: () => exportPdf('Member activity', `Last ${state.days} days to ${activityThrough()}`, [{ title: 'Members', header, body: body() }])
    });
}
