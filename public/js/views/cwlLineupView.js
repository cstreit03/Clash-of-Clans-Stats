/**
 * CWL tab "Lineup planner": the recommended line-up for a round, with locks,
 * rests and a minimum-rounds rule kept on this device per season.
 */
import { store, members } from '../store.js';
import { esc, thImg, fmtSeason, prefs, warPhase } from '../util.js';
import { mountTable, kpi } from '../ui.js';
import { planLineup, defaultRound, seasonForm } from '../cwlLineup.js';
import { exportExcel, exportPdf } from '../export.js';

const f1 = (n) => n == null ? '—' : n.toFixed(1);
const f2 = (n) => n == null ? '—' : n.toFixed(2);
const pct = (p) => p == null ? '—' : `${Math.round(p * 100)}%`;
const WHY = { locked: 'Locked in', rounds: 'Needs rounds', best: 'Best fit', resting: 'Resting', 'fewer stars': 'Fewer expected stars' };

export function lineupHtml() {
    return `<div class="controls" id="luControls"></div>
        <div class="kpis" id="luKpis"></div>
        <section class="card" aria-labelledby="lu-h">
            <div class="card-head"><div><h2 class="card-title" id="lu-h">Recommended line-up</h2>
                <p class="card-sub" id="luSub"></p></div>
                <div class="controls"><button type="button" class="btn btn-sm" id="luReset">Clear locks and rests</button>
                    <button type="button" class="btn btn-sm" id="luCopy">Copy line-up</button></div></div>
            <div id="luTable"></div>
        </section>
        <section class="card" aria-labelledby="lu-b-h">
            <div class="card-head"><div><h2 class="card-title" id="lu-b-h">Sitting out</h2>
                <p class="card-sub">Lock anyone in, or rest a player who asked for a break.</p></div></div>
            <div id="luBench"></div>
        </section>
        <section class="card"><div class="card-head"><h2 class="card-title">How the picks are made</h2></div>
            <ol class="bn-steps">
                <li><b>Skill:</b> the stars each player would expect on a base of their own Town Hall, from their war and CWL attacks so far (adjusted for attacking up or down; few attacks count toward the average).</li>
                <li><b>Opponents:</b> their players' attacks this season and how their bases held up in other rounds.</li>
                <li><b>Pick:</b> line-ups are paired strongest to strongest; the planner keeps the players with the most expected stars, minus half of what their opposite number is expected to take back.</li>
                <li><b>Your calls win:</b> locked players always play, resting players never do, and anyone who needs this round to reach the minimum rounds plays.</li>
            </ol></section>`;
}

export function mountLineup(body, season) {
    const key = `cwlLineup:${season.season}`;
    const saved = prefs.get(key, {});
    const st = {
        round: defaultRound(season),
        locked: new Set(saved.locked || []), resting: new Set(saved.resting || []),
        minRounds: Number.isInteger(saved.minRounds) ? saved.minRounds : 0,
        teamSize: saved.teamSize || season.wars.find(w => w.ours)?.teamSize || 15,
        opponentTag: null
    };
    const save = () => prefs.set(key, { locked: [...st.locked], resting: [...st.resting], minRounds: st.minRounds, teamSize: st.teamSize });
    const total = (season.group.rounds || []).length || 7;
    const ourTag = store.clan.tag;
    const faced = new Set(season.wars.filter(w => w.ours).map(w => w.opponent.tag));
    let plan;

    const controls = () => {
        const target = season.wars.find(w => w.ours && w.round === st.round);
        const opts = (season.group.clans || []).filter(c => c.tag !== ourTag && (!faced.has(c.tag)));
        body.querySelector('#luControls').innerHTML = `
            <label class="field"><span>Round</span><select class="select" id="luRound">${Array.from({ length: total }, (_, i) => i + 1).map(r => {
                const w = season.wars.find(x => x.ours && x.round === r);
                const tag = !w ? 'not drawn yet' : warPhase(w) === 'ended' ? `vs ${w.opponent.name}, played` : `vs ${w.opponent.name}`;
                return `<option value="${r}" ${r === st.round ? 'selected' : ''}>Round ${r} · ${esc(tag)}</option>`;
            }).join('')}</select></label>
            ${target ? '' : `<label class="field"><span>Opponent</span><select class="select" id="luOpp">${opts.length ? opts.map(c => `<option value="${esc(c.tag)}" ${c.tag === st.opponentTag ? 'selected' : ''}>${esc(c.name)}</option>`).join('') : '<option value="">No clans left</option>'}</select></label>`}
            <label class="field"><span>Team size</span><select class="select" id="luSize" ${target ? 'disabled' : ''}>${[15, 30].map(n => `<option ${n === (target?.teamSize || st.teamSize) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
            <label class="field"><span>Everyone plays at least</span><select class="select" id="luMin">${Array.from({ length: total + 1 }, (_, n) => `<option value="${n}" ${n === st.minRounds ? 'selected' : ''}>${n ? `${n} round${n === 1 ? '' : 's'}` : 'No minimum'}</option>`).join('')}</select></label>`;
        if (!target && !st.opponentTag) st.opponentTag = opts[0]?.tag || null;
    };

    const playerCell = (r) => `<div class="cell-player"><img src="${thImg(r.th)}" alt="TH${r.th}" title="TH${r.th}"><a href="#/members/${encodeURIComponent(r.tag)}" title="${esc(r.name)}">${esc(r.name)}</a></div>`;
    const toggles = (r) => `<span class="row" style="gap:6px;justify-content:flex-end">
        <button type="button" class="chip" data-lock="${esc(r.tag)}" aria-pressed="${st.locked.has(r.tag)}">Lock</button>
        <button type="button" class="chip" data-rest="${esc(r.tag)}" aria-pressed="${st.resting.has(r.tag)}">Rest</button></span>`;

    const draw = () => {
        controls();
        plan = planLineup(season, st.round, { allWars: store.wars, ourTag, ourMembers: members(), teamSize: st.teamSize, opponentTag: st.opponentTag,
            locked: st.locked, resting: st.resting, minRounds: st.minRounds });
        const form = seasonForm(season, st.round);
        const p = plan.projected;
        body.querySelector('#luKpis').innerHTML = `
            ${kpi('Projected stars', `${Math.round(p.ours)} – ${Math.round(p.theirs)}`, plan.opponent ? `vs ${esc(plan.opponent.name)}` : 'Pick an opponent', p.ours >= p.theirs ? 'up' : 'down')}
            ${kpi('Our stars per attack', f2(form.our), form.played ? `this season · ${form.win}-${form.loss}` : 'no rounds played yet')}
            ${kpi('Opponents per attack', f2(form.opp), 'against us this season')}
            ${kpi('Their expected skill', f2(plan.enemy.length ? plan.enemy.reduce((s, e) => s + e.skill, 0) / plan.enemy.length : null), `${plan.enemy.length} bases · league average 2.20`)}`;
        const actualNote = plan.actual ? (() => {
            const missing = plan.lineup.filter(r => !plan.actual.has(r.tag)).length;
            return missing ? ` The actual line-up differed by ${missing} player${missing === 1 ? '' : 's'} (marked).` : ' The actual line-up matched.';
        })() : '';
        body.querySelector('#luSub').textContent = `${plan.lineup.length} of ${plan.teamSize} players for round ${st.round}${plan.target ? '' : ' (their line-up is a guess: their strongest roster players)'}.${actualNote}`
            + (plan.overflow ? ' More players are locked or need rounds than there are places: unlock some.' : '');

        mountTable(body.querySelector('#luTable'), {
            caption: 'Recommended line-up', limit: 50, noun: 'players',
            rowClass: r => plan.actual && !plan.actual.has(r.tag) ? 'lu-diff' : '',
            columns: [
                { key: 'pos', label: '#', num: true, value: r => r.pos },
                { key: 'name', label: 'Player', sticky: true, value: r => r.name, render: playerCell },
                { key: 'played', label: 'Rounds', num: true, value: r => r.played, title: 'CWL rounds played before this one' },
                { key: 'skill', label: 'Skill', num: true, value: r => r.skill, render: r => `${f2(r.skill)}<span class="muted lu-n"> · ${r.attacks}</span>`, title: 'Expected stars on their own Town Hall · attacks it is based on' },
                { key: 'enemy', label: 'Opposite', value: r => r.enemy?.pos ?? 99, render: r => r.enemy ? `<span class="muted">#${r.enemy.pos}</span> ${esc(r.enemy.name)} <span class="muted">TH${r.enemy.th}</span>` : '<span class="muted">—</span>' },
                { key: 'mu', label: 'Exp ★', num: true, value: r => r.mu, render: r => `<b>${f1(r.mu)}</b>` },
                { key: 'p3', label: '3★', num: true, value: r => r.p3, render: r => pct(r.p3) },
                { key: 'why', label: 'Why', value: r => r.why, render: r => `<span class="badge${r.why === 'locked' ? ' gold' : r.why === 'rounds' ? ' prep' : ''}">${WHY[r.why]}</span>` },
                { key: 'act', label: '', sortable: false, value: () => 0, render: toggles }
            ],
            rows: plan.lineup
        });
        mountTable(body.querySelector('#luBench'), {
            caption: 'Sitting out', limit: 50, noun: 'players',
            rowClass: r => plan.actual?.has(r.tag) ? 'lu-diff' : '',
            columns: [
                { key: 'name', label: 'Player', sticky: true, value: r => r.name, render: playerCell },
                { key: 'played', label: 'Rounds', num: true, value: r => r.played },
                { key: 'skill', label: 'Skill', num: true, value: r => r.skill, render: r => `${f2(r.skill)}<span class="muted lu-n"> · ${r.attacks}</span>` },
                { key: 'why', label: 'Why', value: r => r.why, render: r => `<span class="badge">${WHY[r.why]}</span>` },
                { key: 'act', label: '', sortable: false, value: () => 0, render: toggles }
            ],
            rows: plan.bench
        });
    };

    body.addEventListener('change', (e) => {
        const t = e.target;
        if (t.id === 'luRound') { st.round = Number(t.value); st.opponentTag = null; }
        else if (t.id === 'luOpp') st.opponentTag = t.value || null;
        else if (t.id === 'luSize') { st.teamSize = Number(t.value); save(); }
        else if (t.id === 'luMin') { st.minRounds = Number(t.value); save(); }
        else return;
        draw();
    });
    body.addEventListener('click', async (e) => {
        const t = e.target.closest('button');
        if (!t) return;
        const tag = t.dataset.lock || t.dataset.rest;
        if (tag) {
            const [set, other] = t.dataset.lock ? [st.locked, st.resting] : [st.resting, st.locked];
            if (set.has(tag)) set.delete(tag); else { set.add(tag); other.delete(tag); }
            save(); draw();
        } else if (t.id === 'luReset') {
            st.locked.clear(); st.resting.clear(); save(); draw();
        } else if (t.id === 'luCopy') {
            const text = `CWL round ${st.round}${plan.opponent ? ` vs ${plan.opponent.name}` : ''} line-up:\n${plan.lineup.map(r => `${r.pos}. ${r.name} (TH${r.th})`).join('\n')}`;
            try { await navigator.clipboard.writeText(text); t.textContent = 'Copied'; } catch { t.textContent = 'Copy failed'; }
            setTimeout(() => { t.textContent = 'Copy line-up'; }, 1600);
        }
    });
    draw();

    const header = ['Pos', 'Player', 'Town Hall', 'Rounds played', 'Skill', 'Attacks', 'Opposite pos', 'Opposite', 'Opposite TH', 'Expected stars', '3-star chance %', 'Why'];
    const rows = () => plan.lineup.map(r => [r.pos, r.name, r.th, r.played, Number(f2(r.skill)), r.attacks, r.enemy?.pos ?? '', r.enemy?.name ?? '', r.enemy?.th ?? '', Number(f1(r.mu)), r.p3 == null ? '' : Math.round(r.p3 * 100), WHY[r.why]]);
    const title = () => `CWL line-up ${season.season} round ${st.round}`;
    return {
        xlsx: () => exportExcel(title(), [{ name: 'Line-up', header, body: rows() }]),
        pdf: () => exportPdf(title(), `${fmtSeason(season.season)} · round ${st.round}${plan.opponent ? ` vs ${plan.opponent.name}` : ''}`, [{ title: 'Recommended line-up', header, body: rows() }])
    };
}
