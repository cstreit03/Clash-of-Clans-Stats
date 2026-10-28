/**
 * Clan Games: each member's points per season, read from their Games Champion
 * achievement (a baseline before the games start, then every 30 minutes; see
 * worker/games.js). Route: #/games or #/games/<YYYY-MM>
 */
import { store } from '../store.js';
import { esc, num, thImg, fmtSeason, timeAgo } from '../util.js';
import { select, bindSelect, kpi, mountTable, tableData, exportButtons, noDataMessage } from '../ui.js';
import { exportExcel, exportPdf, bindExports } from '../export.js';

/** Most points one player can earn in a Clan Games. */
export const MAX_POINTS = 4000;
/** Clan points needed to unlock each reward tier. */
export const TIERS = [3000, 7500, 12000, 18000, 30000, 50000];

const fmtTime = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "2d 5h" / "5h 12m" / "12m" until `ms` from now. */
function until(ms) {
    const m = Math.max(0, Math.round((ms - Date.now()) / 60000));
    const d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

export function phase(season, now = Date.now()) {
    if (now < Date.parse(season.start)) return 'upcoming';
    return now < Date.parse(season.end) ? 'live' : 'ended';
}

/** One table row per player read in `season`. */
export function playerRows(season) {
    const start = Date.parse(season.start);
    return season.players.map(p => ({
        ...p,
        points: Math.max(0, p.value - p.startValue),
        // First read after the games had started: points from before that aren't counted.
        late: Date.parse(p.startAt) > start
    }));
}

function statusBadges(r, ph) {
    const out = [];
    if (r.points >= MAX_POINTS) out.push('<span class="badge gold">Maxed</span>');
    else if (ph === 'upcoming') out.push('<span class="badge prep">Ready</span>');
    else if (r.points === 0) out.push(ph === 'live' ? '<span class="badge draw">Not started</span>' : '<span class="badge loss">No points</span>');
    if (r.late) out.push('<span class="badge warn" title="First read after the games started: points earned before then are not counted">Joined late</span>');
    if (!r.inClan) out.push('<span class="badge draw">Left clan</span>');
    return out.join(' ');
}

const statusText = (r, ph) => [
    r.points >= MAX_POINTS ? 'Maxed' : ph === 'upcoming' ? 'Ready' : r.points === 0 ? (ph === 'live' ? 'Not started' : 'No points') : '',
    r.late ? 'Joined late' : '', !r.inClan ? 'Left clan' : ''
].filter(Boolean).join(', ');

function tiersHtml(total) {
    const reached = TIERS.filter(t => total >= t).length;
    const next = TIERS[reached];
    return `<section class="card" aria-labelledby="tiers-h">
        <div class="card-head"><div><h2 class="card-title" id="tiers-h">Reward tiers</h2>
            <p class="card-sub">${reached === TIERS.length ? 'Every tier unlocked' : `${num(next - total)} points to tier ${reached + 1}`}</p></div></div>
        <ol class="tiers">${TIERS.map((t, i) => {
            const from = TIERS[i - 1] || 0;
            const fill = Math.min(1, Math.max(0, (total - from) / (t - from)));
            return `<li class="${total >= t ? 'reached' : ''}">
                <div class="bar-track" aria-hidden="true"><div class="bar-fill" style="width:${fill * 100}%"></div></div>
                <span class="tier-name">Tier ${i + 1}${total >= t ? '<span class="sr-only"> (unlocked)</span>' : ''}</span>
                <span class="tier-pts">${num(t)}</span></li>`;
        }).join('')}</ol></section>`;
}

export function render(root, { season: wanted }) {
    if (!store.clan) { root.innerHTML = `<h1 class="sr-only">Clan Games</h1>${noDataMessage()}`; return; }
    const data = store.games || { schedule: null, seasons: [] };
    const next = data.schedule;
    const nextText = next ? `The next Clan Games run ${fmtTime(next.start)} – ${fmtTime(next.end)}.` : '';
    const howto = `Clash of Clans doesn't publish Clan Games scores, so each member's points are worked out from their
        <b>Games Champion</b> achievement, which counts every Clan Games point they have earned: it is read once in the
        12 hours before the games start, every 30 minutes while they run, and once more after they end.`;

    if (!data.seasons.length) {
        root.innerHTML = `<div class="page-head"><h1 class="page-title">Clan Games</h1></div>
            <div class="card empty"><strong>No Clan Games tracked yet</strong>${esc(nextText)}</div>
            <p class="note" style="margin-top:12px">${howto}</p>`;
        return;
    }

    const season = data.seasons.find(s => s.season === wanted) || data.seasons[0];
    const ph = phase(season);
    const rows = playerRows(season);
    const total = rows.reduce((s, r) => s + r.points, 0);
    const scored = rows.filter(r => r.points > 0);
    const maxed = rows.filter(r => r.points >= MAX_POINTS).length;
    const late = rows.filter(r => r.late).length;
    const sub = ph === 'live' ? `<span class="badge live">Live</span> ends in ${until(Date.parse(season.end))}`
        : ph === 'upcoming' ? `Starts in ${until(Date.parse(season.start))} (${esc(fmtTime(season.start))})`
        : `Ended ${esc(fmtTime(season.end))}`;

    root.innerHTML = `
        <div class="page-head">
            <div><h1 class="page-title">Clan Games</h1><p class="page-sub">${esc(fmtSeason(season.season))} · ${sub}</p></div>
            <div class="controls">
                ${select('season', 'Clan Games', data.seasons.map(s => ({ value: s.season, label: fmtSeason(s.season) })), season.season, { hideLabel: true })}
                ${exportButtons()}
            </div>
        </div>
        <div class="stack">
            <div class="kpis">
                ${kpi('Clan points', num(total), `${TIERS.filter(t => total >= t).length} of ${TIERS.length} tiers`)}
                ${kpi('Participants', `${scored.length}<span class="muted" style="font-size:16px;font-weight:600"> / ${rows.length}</span>`, 'members with points')}
                ${kpi('Maxed', num(maxed), `at ${num(MAX_POINTS)} points`)}
                ${kpi('Average', scored.length ? num(total / scored.length) : '—', 'per participant')}
            </div>
            ${tiersHtml(total)}
            <section class="card" aria-labelledby="players-h">
                <div class="card-head"><div><h2 class="card-title" id="players-h">Players</h2>
                    <p class="card-sub">${ph === 'upcoming' ? 'Baselines are being read; points show once the games start.' : `${num(MAX_POINTS)} points max per player`}</p></div></div>
                <div id="gamesTable"></div>
            </section>
            <p class="note">${howto}${late ? ` ${late === 1 ? 'One player was' : `${late} players were`} first read after the games started
                (joined the clan during them, or tracking began mid-games), so points they earned before then are missing.` : ''}
                Points earned for another clan during the same games are counted too.</p>
        </div>`;

    const columns = [
        { key: 'name', label: 'Player', sticky: true, value: r => r.name, render: r => `<div class="cell-player">${r.townHall ? `<img src="${thImg(r.townHall)}" alt="TH${r.townHall}">` : ''}<a class="player-link" href="#/members/${encodeURIComponent(r.tag.slice(1))}" title="${esc(r.name)}">${esc(r.name)}</a></div>` },
        { key: 'points', label: 'Points', num: true, value: r => r.points, render: r => `<div class="games-pts"><div class="bar-track" aria-hidden="true"><div class="bar-fill" style="width:${Math.min(1, r.points / MAX_POINTS) * 100}%"></div></div><b>${num(r.points)}</b></div>` },
        { key: 'status', label: 'Status', value: r => statusText(r, ph), render: r => statusBadges(r, ph) || '<span class="muted">—</span>' },
        { key: 'read', label: 'Last read', value: r => r.valueAt, render: r => `<span title="${esc(fmtTime(r.valueAt))}">${esc(timeAgo(r.valueAt))}</span>`, exportValue: r => fmtTime(r.valueAt) }
    ];
    mountTable(root.querySelector('#gamesTable'), { columns, rows, sort: { key: 'points', dir: 'desc' }, caption: 'Clan Games points by player', noun: 'players', limit: 50 });
    bindSelect(root, 'season', v => { location.hash = `#/games/${v}`; });

    const title = `Clan Games ${season.season}`;
    const sheet = () => ({ name: 'Players', ...tableData(columns, [...rows].sort((a, b) => b.points - a.points)) });
    bindExports(root, {
        xlsx: () => exportExcel(title, [sheet()]),
        pdf: () => { const s = sheet(); return exportPdf(title, `${num(total)} clan points · ${scored.length} participants · ${maxed} maxed`, [{ title: s.name, header: s.header, body: s.body }]); }
    });
}
