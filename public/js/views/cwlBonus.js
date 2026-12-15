/**
 * CWL bonus medals: who gets the season's bonus medals. Leaders rank players by
 * total stars (rewards playing every round) or stars per attack (fair to rested
 * players, with a minimum number of attacks); ties go to more attacks up than
 * down, then average destruction. A missed attack rules a player out.
 *
 * The number of medals is whatever the game offers this season, so leaders type
 * it in. The top eligible players are picked; unticking one (say, a maxed player
 * who doesn't need it) passes the medal to the next in line, and anyone further
 * down can be ticked by hand. Choices are kept on this device per season; the
 * clan's default ranking comes from the Clan rules page.
 */
import { store, loadRules } from '../store.js';
import { esc, thImg, fmtSeason, prefs } from '../util.js';
import { mountTable, kpi, seg, bindToggle } from '../ui.js';
import { cwlBonusRanking } from '../stats.js';
import { exportExcel, exportPdf } from '../export.js';

const DEFAULT_MEDALS = 8;
const DEFAULT_MIN_ATTACKS = 4;
const pct = (n) => `${Math.round(n)}%`;
const f2 = (n) => n.toFixed(2);
const netText = (n) => n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
const OUT_LABEL = { missed: 'Missed', few: 'Too few', none: 'No attacks' };

/** The clan's default ranking (Clan rules page), when it's loaded. */
const clanDefault = () => store.rules?.config?.bonus || null;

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
                <div class="controls bn-mode" id="bnMode"></div>
                <div id="bnTable"></div>
        </section>
        <div class="grid-2">
                <section class="card" aria-labelledby="bn-how"><div class="card-head"><h2 class="card-title" id="bn-how">How the ranking works</h2></div>
                    <div id="bnHow"></div>
                </section>
                <section class="card" aria-labelledby="bn-who"><div class="card-head"><h2 class="card-title" id="bn-who">Picking</h2></div>
                    <p class="note">The top players are ticked. Untick anyone who doesn't need a medal (a maxed player, say) and it passes to the next player in line. Tick anyone further down to give them one by hand.</p>
                    <p class="note" style="margin-top:8px">A missed attack rules a player out for the season.</p>
                </section>
        </div>`;
}

export function mountBonus(body, season) {
    const rounds = Math.max((season.group.rounds || []).length, ...season.wars.filter(w => w.ours).map(w => w.round), 1);
    const key = `cwlBonus:${season.season}`;
    const saved = prefs.get(key, {}) || {};
    let medals = Number.isInteger(saved.medals) ? saved.medals : DEFAULT_MEDALS;
    // A ranking picked on this page wins; otherwise the clan's default from the Clan rules page.
    let local = saved.rankBy ? { rankBy: saved.rankBy, minAttacks: saved.minAttacks ?? DEFAULT_MIN_ATTACKS } : null;
    const mode = () => local || clanDefault() || { rankBy: 'stars', minAttacks: DEFAULT_MIN_ATTACKS };
    const excluded = new Set(saved.excluded || []);    // unticked though in the top
    const added = new Set(saved.added || []);          // ticked though below the top
    const save = () => prefs.set(key, { medals, excluded: [...excluded], added: [...added], ...(local || {}) });

    let list, picked, top;
    const compute = () => {
        list = cwlBonusRanking(season, mode());
        top = new Set(list.filter(p => p.eligible && !excluded.has(p.tag)).slice(0, medals).map(p => p.tag));
        const ok = new Set(list.filter(p => p.eligible).map(p => p.tag));
        picked = new Set([...top, ...[...added].filter(t => ok.has(t))]);
    };

    const renderMode = () => {
        const m = mode();
        body.querySelector('#bnMode').innerHTML = `${seg('bnRank', 'Rank by', [{ value: 'stars', label: 'Total stars' }, { value: 'avg', label: 'Stars per attack' }], m.rankBy)}
            ${m.rankBy === 'avg' ? `<label class="check">At least <select class="select" id="bnMin">${Array.from({ length: rounds }, (_, i) => i + 1).map(n => `<option ${n === m.minAttacks ? 'selected' : ''}>${n}</option>`).join('')}</select> attacks</label>` : ''}
            <span class="note">${local ? `Your choice on this device${clanDefault() ? ' · <button type="button" class="linklike" id="bnDefault">use the clan default</button>' : ''}` : clanDefault() ? 'Clan default, set on <a href="#/rules">Clan rules</a>' : ''}</span>`;
        bindToggle(body.querySelector('#bnMode'), 'bnRank', v => { local = { ...mode(), rankBy: v }; save(); refreshAll(); });
        body.querySelector('#bnMin')?.addEventListener('change', (e) => { local = { ...mode(), minAttacks: Number(e.target.value) }; save(); refreshAll(); });
        body.querySelector('#bnDefault')?.addEventListener('click', () => { local = null; save(); refreshAll(); });
        const avg = m.rankBy === 'avg';
        body.querySelector('#bnHow').innerHTML = `<ol class="bn-steps">
                <li>${avg ? `<b>Most stars per attack</b>, for players with at least ${m.minAttacks} attack${m.minAttacks === 1 ? '' : 's'}. Fair to players who were rested.` : '<b>Most stars</b> across the season. Rewards playing every round.'}</li>
                <li><b>Then +/−:</b> attacks on a higher Town Hall (+) minus attacks on a lower one (−). Mirrors on the same Town Hall count as neither.</li>
                <li><b>Then average destruction.</b></li>
            </ol>
            <p class="note">Attacking down is never a penalty on its own: it only matters on a tie.</p>`;
    };

    const renderKpis = () => {
        const m = mode();
        const eligible = list.filter(p => p.eligible);
        const best = eligible[0];
        const tie = eligible.find(p => p.tieNote && p.rank <= medals + 1);
        const value = (p) => m.rankBy === 'avg' ? `${f2(p.avgStars)} ★` : `${p.stars} ★`;
        const outs = ['missed', 'few', 'none'].map(k => [k, list.filter(p => p.out === k).length]).filter(([, n]) => n)
            .map(([k, n]) => `${n} ${k === 'missed' ? 'missed an attack' : k === 'few' ? 'too few attacks' : 'no attacks'}`).join(' · ');
        body.querySelector('#bnKpis').innerHTML = `
            <div class="kpi"><label class="kpi-label" for="bnMedals">Bonus medals to give</label>
                <p class="kpi-value"><input class="input bn-medals" id="bnMedals" type="number" min="0" max="50" value="${medals}" inputmode="numeric"></p>
                <p class="kpi-sub">Type the number the game shows</p></div>
            ${kpi('Eligible', `${eligible.length}<span class="muted" style="font-size:16px;font-weight:500"> / ${list.length}</span>`, outs || 'Everyone can get one')}
            ${kpi(m.rankBy === 'avg' ? 'Best per attack' : 'Most stars', best ? value(best) : '—', best ? esc(best.name) : '')}
            ${kpi('Closest call', tie ? value(tie) : 'None', tie ? `${esc(tie.name)} placed on ${tie.tieNote === 'net' ? '+/−' : tie.tieNote === 'dest' ? 'destruction' : 'name'}` : 'No ties near the cut-off')}`;
        body.querySelector('#bnMedals').addEventListener('change', (e) => {
            medals = Math.max(0, Math.min(50, Math.round(Number(e.target.value) || 0)));
            save();
            refreshAll();
        });
    };

    const columns = () => {
        const avg = mode().rankBy === 'avg';
        return [
            { key: 'rank', label: '#', num: true, value: r => r.rank ?? 999, render: r => r.rank ?? '<span class="muted">—</span>' },
            { key: 'name', label: 'Player', sticky: true, value: r => r.name, render: r => `<div class="cell-player"><img src="${thImg(r.th)}" alt="TH${r.th}" title="TH${r.th}"><a href="#/members/${encodeURIComponent(r.tag)}" title="${esc(r.name)}">${esc(r.name)}</a></div>` },
            ...Array.from({ length: rounds }, (_, i) => ({ key: `r${i + 1}`, label: `R${i + 1}`, num: true, className: 'bn-round', sortable: false, value: r => r.rounds[i + 1]?.stars ?? null, render: r => roundCell(r.rounds[i + 1]) })),
            { key: 'attacks', label: 'Attacks', num: true, value: r => r.attacks },
            { key: 'stars', label: 'Stars', num: true, value: r => r.stars, render: r => avg ? `${r.stars}` : `<b>${r.stars}</b>` },
            { key: 'avgStars', label: '★ / attack', num: true, value: r => r.avgStars, render: r => !r.attacks ? '<span class="muted">—</span>' : avg ? `<b>${f2(r.avgStars)}</b>` : f2(r.avgStars) },
            { key: 'net', label: '+/−', num: true, value: r => r.net, title: 'Attacks up minus attacks down', render: r => `<span class="${r.net > 0 ? 'up' : r.net < 0 ? 'down' : 'muted'}" title="${r.up} up, ${r.down} down">${netText(r.net)}</span>` },
            { key: 'avg', label: 'Avg %', num: true, value: r => r.avgDestruction, render: r => r.attacks ? pct(r.avgDestruction) : '<span class="muted">—</span>' },
            { key: 'bonus', label: 'Bonus', sortable: false, value: r => picked.has(r.tag) ? 1 : 0,
                render: r => r.eligible
                    ? `<span class="bn-pick"><input type="checkbox" class="check-input" data-pick="${esc(r.tag)}" ${picked.has(r.tag) ? 'checked' : ''} aria-label="Give ${esc(r.name)} a bonus medal">${excluded.has(r.tag) ? '<span class="note">skipped</span>' : added.has(r.tag) ? '<span class="note">added</span>' : ''}</span>`
                    : `<span class="badge" title="${r.out === 'missed' ? `${r.missed} missed attack${r.missed === 1 ? '' : 's'}` : r.out === 'few' ? `Needs ${mode().minAttacks} attacks` : 'No attacks yet'}">${OUT_LABEL[r.out]}</span>` }
        ];
    };
    const tableEl = body.querySelector('#bnTable');
    const refreshTable = () => {
        mountTable(tableEl, { columns: columns(), rows: list, caption: 'CWL bonus ranking', limit: 50, noun: 'players',
            rowClass: r => !r.eligible ? 'bn-out' : picked.has(r.tag) ? 'highlight' : '' });
        const n = picked.size;
        body.querySelector('#bnPicked').textContent = `${n} of ${medals} picked`;
        body.querySelector('#bnPicked').className = `note${n > medals ? ' down' : ''}`;
        body.querySelector('#bnReset').textContent = `Reset to top ${medals}`;
    };
    const refreshAll = () => { compute(); renderMode(); renderKpis(); refreshTable(); };

    tableEl.addEventListener('change', (e) => {
        const box = e.target.closest('[data-pick]');
        if (!box) return;
        const tag = box.dataset.pick;
        if (box.checked) { if (excluded.has(tag)) excluded.delete(tag); else added.add(tag); }
        else { if (added.has(tag)) added.delete(tag); else excluded.add(tag); }
        save();
        compute(); renderKpis(); refreshTable();
    });
    body.querySelector('#bnReset').addEventListener('click', () => { excluded.clear(); added.clear(); save(); compute(); renderKpis(); refreshTable(); });
    body.querySelector('#bnCopy').addEventListener('click', async (e) => {
        const avg = mode().rankBy === 'avg';
        const names = list.filter(p => picked.has(p.tag)).map((p, i) => `${i + 1}. ${p.name} (${avg ? `${f2(p.avgStars)}★ per attack` : `${p.stars}★`})`);
        const text = `CWL ${fmtSeason(season.season)} bonus medals:\n${names.join('\n')}`;
        try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; }
        catch { e.target.textContent = 'Copy failed'; }
        setTimeout(() => { e.target.textContent = 'Copy list'; }, 1600);
    });
    refreshAll();
    // Signed-in members: fetch the clan's default ranking once, then show it unless this device chose one.
    if (!store.rules && store.session?.role && !store.session.roleUnconfirmed) {
        loadRules().then(() => { if (!local && clanDefault() && tableEl.isConnected) refreshAll(); }).catch(() => {});
    }

    const header = () => ['Rank', 'Player', 'Town Hall', ...Array.from({ length: rounds }, (_, i) => `R${i + 1}`), 'Attacks', 'Stars', 'Stars per attack', 'Up', 'Down', '+/-', 'Avg destruction %', 'Missed', 'Bonus'];
    const data = () => list.map(p => [p.rank ?? '', p.name, p.th,
        ...Array.from({ length: rounds }, (_, i) => {
            const r = p.rounds[i + 1];
            if (!r) return '';
            if (r.missed) return 'missed';
            if (r.stars == null) return '';
            return `${r.stars}${r.thDiff > 0 ? '+' : r.thDiff < 0 ? '-' : ''}`;
        }),
        p.attacks, p.stars, Number(f2(p.avgStars)), p.up, p.down, p.net, Math.round(p.avgDestruction), p.missed, picked.has(p.tag) ? 'Yes' : '']);
    const title = `CWL bonus medals ${season.season}`;
    const sub = () => `${fmtSeason(season.season)} · ranked by ${mode().rankBy === 'avg' ? `stars per attack (at least ${mode().minAttacks} attacks)` : 'total stars'}`;
    return {
        xlsx: () => exportExcel(title, [{ name: 'Bonus medals', header: header(), body: data() }]),
        pdf: () => exportPdf(title, sub(), [{ title: 'Bonus ranking', header: header(), body: data() }])
    };
}
