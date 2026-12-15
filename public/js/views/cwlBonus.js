/**
 * CWL bonus medals: who gets the season's bonus medals. Players are ranked by
 * total stars; ties go to more attacks up than down, then average destruction.
 * A missed attack rules a player out. The number of medals is whatever the game
 * offers this season, so leaders type it in; the top eligible players are
 * picked and any pick can be changed by hand (kept on this device per season).
 */
import { esc, thImg, fmtSeason, prefs } from '../util.js';
import { mountTable, kpi } from '../ui.js';
import { cwlBonusRanking } from '../stats.js';
import { exportExcel, exportPdf } from '../export.js';

const DEFAULT_MEDALS = 8;
const pct = (n) => `${Math.round(n)}%`;
const netText = (n) => n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';

/** One round: the stars, with an up/down marker in a fixed-width slot so the digits line up. */
function roundCell(r) {
    if (!r) return '<span class="bn-cell muted">·</span>';
    if (r.missed) return '<span class="bn-cell down" title="Missed attack">✕</span>';
    if (r.pending) return '<span class="bn-cell muted" title="Not attacked yet">–</span>';
    if (r.stars == null) return '<span class="bn-cell muted">·</span>';
    const mark = r.thDiff > 0 ? '<i class="bn-mark up" aria-label="attacked up">+</i>'
        : r.thDiff < 0 ? '<i class="bn-mark down" aria-label="attacked down">−</i>' : '<i class="bn-mark"></i>';
    const title = `${r.stars}★ ${Math.round(r.destruction)}% on TH${r.defTh ?? '?'} (you TH${r.th})`;
    return `<span class="bn-cell${r.stars === 3 ? ' strong' : ''}" title="${esc(title)}"><i class="bn-mark"></i>${r.stars}${mark}</span>`;
}

export function bonusHtml() {
    return `<div class="kpis four" id="bnKpis"></div>
        <section class="card" aria-labelledby="bn-h">
                <div class="card-head"><h2 class="card-title" id="bn-h">Ranking</h2>
                    <div class="controls"><span class="note" id="bnPicked"></span>
                        <button type="button" class="btn" id="bnReset">Reset to top</button>
                        <button type="button" class="btn" id="bnCopy">Copy list</button></div></div>
                <div id="bnTable"></div>
        </section>
        <div class="grid-2">
                <section class="card" aria-labelledby="bn-how"><div class="card-head"><h2 class="card-title" id="bn-how">How the ranking works</h2></div>
                    <ol class="bn-steps">
                        <li><b>Most stars</b> across the season.</li>
                        <li><b>Then +/−:</b> attacks on a higher Town Hall (+) minus attacks on a lower one (−). Mirrors on the same Town Hall count as neither.</li>
                        <li><b>Then average destruction.</b></li>
                    </ol>
                    <p class="note">Attacking down is never a penalty on its own: it only matters when stars are tied.</p>
                </section>
                <section class="card" aria-labelledby="bn-who"><div class="card-head"><h2 class="card-title" id="bn-who">Who can get a medal</h2></div>
                    <p class="note">Anyone who used every attack they were in the lineup for. A missed attack rules a player out for the season.</p>
                </section>
        </div>`;
}

export function mountBonus(body, season) {
    const list = cwlBonusRanking(season);
    const rounds = Math.max((season.group.rounds || []).length, ...season.wars.filter(w => w.ours).map(w => w.round), 1);
    const key = `cwlBonus:${season.season}`;
    const saved = prefs.get(key, null);
    let medals = Number.isInteger(saved?.medals) ? saved.medals : DEFAULT_MEDALS;
    const topN = () => new Set(list.filter(p => p.eligible).slice(0, medals).map(p => p.tag));
    let picked = Array.isArray(saved?.picked) ? new Set(saved.picked) : topN();
    const save = () => prefs.set(key, { medals, picked: [...picked] });

    const eligible = list.filter(p => p.eligible);
    const best = eligible[0];
    const tie = eligible.find(p => p.tieNote && p.rank <= medals + 1);

    const renderKpis = () => {
        body.querySelector('#bnKpis').innerHTML = `
            <div class="kpi"><label class="kpi-label" for="bnMedals">Bonus medals to give</label>
                <p class="kpi-value"><input class="input bn-medals" id="bnMedals" type="number" min="0" max="50" value="${medals}" inputmode="numeric"></p>
                <p class="kpi-sub">Type the number the game shows</p></div>
            ${kpi('Eligible', `${eligible.length}<span class="muted" style="font-size:16px;font-weight:500"> / ${list.length}</span>`, `${list.length - eligible.length} ruled out by a missed attack`)}
            ${kpi('Most stars', best ? `${best.stars} ★` : '—', best ? esc(best.name) : '')}
            ${kpi('Closest call', tie ? `${tie.stars} ★` : 'None', tie ? `${esc(tie.name)} placed on ${tie.tieNote === 'net' ? '+/−' : tie.tieNote === 'dest' ? 'destruction' : 'name'}` : 'No ties near the cut-off')}`;
        body.querySelector('#bnMedals').addEventListener('change', (e) => {
            const n = Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0)));
            medals = n;
            picked = topN();
            save();
            renderKpis();
            table.refresh();
        });
    };

    const columns = [
        { key: 'rank', label: '#', num: true, value: r => r.rank ?? 999, render: r => r.rank ?? '<span class="muted">—</span>' },
        { key: 'name', label: 'Player', sticky: true, value: r => r.name, render: r => `<div class="cell-player"><img src="${thImg(r.th)}" alt="TH${r.th}" title="TH${r.th}"><a href="#/members/${encodeURIComponent(r.tag)}" title="${esc(r.name)}">${esc(r.name)}</a></div>` },
        ...Array.from({ length: rounds }, (_, i) => ({ key: `r${i + 1}`, label: `R${i + 1}`, num: true, className: 'bn-round', sortable: false, value: r => r.rounds[i + 1]?.stars ?? null, render: r => roundCell(r.rounds[i + 1]) })),
        { key: 'stars', label: 'Stars', num: true, value: r => r.stars, render: r => `<b>${r.stars}</b>` },
        { key: 'updown', label: 'Up / down', num: true, sortable: false, value: r => r.net, render: r => `<span class="${r.up ? 'up' : 'muted'}">${r.up}</span> <span class="muted">/</span> <span class="${r.down ? 'down' : 'muted'}">${r.down}</span>` },
        { key: 'net', label: '+/−', num: true, value: r => r.net, render: r => `<span class="${r.net > 0 ? 'up' : r.net < 0 ? 'down' : 'muted'}">${netText(r.net)}</span>` },
        { key: 'avg', label: 'Avg %', num: true, value: r => r.avgDestruction, render: r => r.attacks ? pct(r.avgDestruction) : '<span class="muted">—</span>' },
        { key: 'bonus', label: 'Bonus', sortable: false, value: r => picked.has(r.tag) ? 1 : 0,
            render: r => r.eligible
                ? `<input type="checkbox" class="check-input" data-pick="${esc(r.tag)}" ${picked.has(r.tag) ? 'checked' : ''} aria-label="Give ${esc(r.name)} a bonus medal">`
                : `<span class="badge" title="${r.missed} missed attack${r.missed === 1 ? '' : 's'}">Missed</span>` }
    ];
    const tableEl = body.querySelector('#bnTable');
    const table = {
        refresh() {
            mountTable(tableEl, { columns, rows: list, caption: 'CWL bonus ranking', limit: 50, noun: 'players',
                rowClass: r => !r.eligible ? 'bn-out' : picked.has(r.tag) ? 'highlight' : '' });
            const n = [...picked].length;
            body.querySelector('#bnPicked').textContent = `${n} of ${medals} picked`;
            body.querySelector('#bnPicked').className = `note${n > medals ? ' down' : ''}`;
            body.querySelector('#bnReset').textContent = `Reset to top ${medals}`;
        }
    };
    tableEl.addEventListener('change', (e) => {
        const box = e.target.closest('[data-pick]');
        if (!box) return;
        if (box.checked) picked.add(box.dataset.pick); else picked.delete(box.dataset.pick);
        save();
        table.refresh();
    });
    body.querySelector('#bnReset').addEventListener('click', () => { picked = topN(); save(); table.refresh(); });
    body.querySelector('#bnCopy').addEventListener('click', async (e) => {
        const names = list.filter(p => picked.has(p.tag)).map((p, i) => `${i + 1}. ${p.name} (${p.stars}★)`);
        const text = `CWL ${fmtSeason(season.season)} bonus medals:\n${names.join('\n')}`;
        try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; }
        catch { e.target.textContent = 'Copy failed'; }
        setTimeout(() => { e.target.textContent = 'Copy list'; }, 1600);
    });
    renderKpis();
    table.refresh();

    const header = ['Rank', 'Player', 'Town Hall', ...Array.from({ length: rounds }, (_, i) => `R${i + 1}`), 'Stars', 'Up', 'Down', '+/-', 'Avg destruction %', 'Missed', 'Bonus'];
    const data = () => list.map(p => [p.rank ?? '', p.name, p.th,
        ...Array.from({ length: rounds }, (_, i) => {
            const r = p.rounds[i + 1];
            if (!r) return '';
            if (r.missed) return 'missed';
            if (r.stars == null) return '';
            return `${r.stars}${r.thDiff > 0 ? '+' : r.thDiff < 0 ? '-' : ''}`;
        }),
        p.stars, p.up, p.down, p.net, Math.round(p.avgDestruction), p.missed, picked.has(p.tag) ? 'Yes' : '']);
    const title = `CWL bonus medals ${season.season}`;
    return {
        xlsx: () => exportExcel(title, [{ name: 'Bonus medals', header, body: data() }]),
        pdf: () => exportPdf(title, fmtSeason(season.season), [{ title: 'Bonus ranking', header, body: data() }])
    };
}
