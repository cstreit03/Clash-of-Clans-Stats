/**
 * Clan Games: each member's points per season, read from their Games Champion
 * achievement. Seasons are detected, not scheduled: one starts when anyone's
 * value rises and ends after 36 h without a change (see worker/games.js).
 * Route: #/games or #/games/<YYYY-MM>
 */
import { store } from '../store.js';
import { esc, num, thImg, fmtSeason, timeAgo } from '../util.js';
import { select, bindSelect, kpi, mountTable, tableData, exportButtons, noDataMessage } from '../ui.js';
import { exportExcel, exportPdf, bindExports } from '../export.js';

/** Most points one player can earn in a Clan Games (past BONUS_POINTS they only add to the clan total). */
export const MAX_POINTS = 10000;
/** Points that earn a player the bonus reward. */
export const BONUS_POINTS = 4000;
/** Clan points needed to unlock each reward tier. */
export const TIERS = [3000, 7500, 12000, 18000, 30000, 50000];

const fmtTime = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export const isLive = (season) => !season.end;

/** One table row per player read in `season`. */
export function playerRows(season) {
    const start = Date.parse(season.start);
    return season.players.map(p => ({
        ...p,
        points: Math.max(0, p.value - p.startValue),
        // No reading from before the games started: points from before the first one aren't counted.
        late: Date.parse(p.startAt) >= start
    }));
}

function statusBadges(r, live) {
    const out = [];
    if (r.points >= BONUS_POINTS) out.push(`<span class="badge gold" title="${num(BONUS_POINTS)}+ points: earned the bonus reward">Bonus earned</span>`);
    if (r.points >= MAX_POINTS) out.push(`<span class="badge draw" title="Reached the ${num(MAX_POINTS)}-point cap">Maxed</span>`);
    else if (r.points === 0) out.push(live ? '<span class="badge draw">Not started</span>' : '<span class="badge loss">No points</span>');
    if (r.late) out.push('<span class="badge warn" title="First read after the games started: points earned before then are not counted">Joined late</span>');
    if (!r.inClan) out.push('<span class="badge draw">Left clan</span>');
    return out.join(' ');
}

const statusText = (r, live) => [
    r.points >= MAX_POINTS ? 'Bonus earned, maxed' : r.points >= BONUS_POINTS ? 'Bonus earned' : r.points === 0 ? (live ? 'Not started' : 'No points') : '',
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
    const data = store.games || { seasons: [] };
    const howto = `Clash of Clans doesn't publish Clan Games scores, so each member's points are worked out from their
        <b>Games Champion</b> achievement, which counts every Clan Games point they have earned and only moves while Clan Games run.
        Everyone is read every 6 hours; when anyone's value rises the games have started, each member's last reading from before
        then is their baseline, and they are read every 30 minutes until nobody's value has changed for 36 hours.`;

    if (!data.seasons.length) {
        root.innerHTML = `<div class="page-head"><h1 class="page-title">Clan Games</h1></div>
            <div class="card empty"><strong>No Clan Games tracked yet</strong>They show up here as soon as a member earns their first points.</div>
            <details class="disclosure" style="margin-top:12px"><summary>How points are counted</summary><p class="note">${howto}</p></details>`;
        return;
    }

    const season = data.seasons.find(s => s.season === wanted) || data.seasons[0];
    const live = isLive(season);
    const rows = playerRows(season);
    const total = rows.reduce((s, r) => s + r.points, 0);
    const scored = rows.filter(r => r.points > 0);
    const maxed = rows.filter(r => r.points >= MAX_POINTS).length;
    const bonus = rows.filter(r => r.points >= BONUS_POINTS).length;
    const late = rows.filter(r => r.late).length;
    const sub = live ? `<span class="badge live">Live</span> first points ${esc(fmtTime(season.start))} · latest ${esc(timeAgo(season.lastChange))}`
        : `${esc(fmtTime(season.start))} – ${esc(fmtTime(season.end))}`;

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
                ${kpi('Bonus earned', num(bonus), `${num(BONUS_POINTS)}+ points${maxed ? ` · ${num(maxed)} maxed at ${num(MAX_POINTS)}` : ''}`)}
                ${kpi('Average', scored.length ? num(total / scored.length) : '—', 'per participant')}
            </div>
            ${tiersHtml(total)}
            <section class="card" aria-labelledby="players-h">
                <div class="card-head"><div><h2 class="card-title" id="players-h">Players</h2></div></div>
                <div id="gamesTable"></div>
            </section>
            <details class="disclosure"><summary>How points are counted</summary><p class="note">${num(BONUS_POINTS)} points earn the bonus reward (marked on each bar); points past that only add to the clan total, up to ${num(MAX_POINTS)}. ${howto}${late ? ` ${late === 1 ? 'One player was' : `${late} players were`} first read after the games started
                (joined the clan during them, or tracking began mid-games), so points they earned before then are missing.` : ''}
                Points earned for another clan during the same games are counted too.</p></details>
        </div>`;

    const columns = [
        { key: 'name', label: 'Player', sticky: true, value: r => r.name, render: r => `<div class="cell-player">${r.townHall ? `<img src="${thImg(r.townHall)}" alt="TH${r.townHall}">` : ''}<a class="player-link" href="#/members/${encodeURIComponent(r.tag.slice(1))}" title="${esc(r.name)}">${esc(r.name)}</a></div>` },
        { key: 'points', label: 'Points', num: true, value: r => r.points, render: r => `<div class="games-pts"><div class="bar-track" aria-hidden="true"><div class="bar-fill" style="width:${Math.min(1, r.points / MAX_POINTS) * 100}%"></div></div><b>${num(r.points)}</b></div>` },
        { key: 'status', label: 'Status', value: r => statusText(r, live), render: r => statusBadges(r, live) || '<span class="muted">—</span>' },
        { key: 'read', label: 'Last read', value: r => r.valueAt, render: r => `<span title="${esc(fmtTime(r.valueAt))}">${esc(timeAgo(r.valueAt))}</span>`, exportValue: r => fmtTime(r.valueAt) }
    ];
    mountTable(root.querySelector('#gamesTable'), { columns, rows, sort: { key: 'points', dir: 'desc' }, caption: 'Clan Games points by player', noun: 'players', limit: 50 });
    bindSelect(root, 'season', v => { location.hash = `#/games/${v}`; });

    const title = `Clan Games ${season.season}`;
    const sheet = () => ({ name: 'Players', ...tableData(columns, [...rows].sort((a, b) => b.points - a.points)) });
    const summary = `${num(total)} clan points · ${scored.length} participants · ${bonus} earned the bonus · ${maxed} maxed`;
    bindExports(root, {
        xlsx: () => exportExcel(title, [sheet()], { subtitle: summary }),
        pdf: () => { const s = sheet(); return exportPdf(title, summary, [{ title: s.name, header: s.header, body: s.body }]); }
    });
}
