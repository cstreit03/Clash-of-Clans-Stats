/**
 * War building blocks shared by Overview, Wars and War detail.
 */
import { esc, assetUrl, parseCoc, warPhase, countdown, fmtDate, num, resultLabel, scoreResult, warResult, chance } from '../util.js';
import { predictWar, prewarPrediction, predictionTimeline, yieldToPage } from '../predict.js';
import { chart, cssVar } from '../charts.js';
import { store } from '../store.js';

export function phaseBadge(phase, kind, round) {
    const cwl = kind === 'cwl' ? `<span class="badge gold">CWL${round ? ` · Round ${round}` : ''}</span>` : '';
    const map = {
        preparation: '<span class="badge prep">Preparation day</span>',
        inWar: '<span class="badge live"><span class="dot live" aria-hidden="true"></span>Battle day</span>',
        ended: '<span class="badge">Ended</span>',
        unconfirmed: '<span class="badge warn" title="The last snapshot was taken before the war ended.">Final not captured</span>'
    };
    return `<span class="row-wrap">${cwl}${map[phase] || ''}</span>`;
}

export function resultBadge(result) {
    return result ? `<span class="badge ${result}">${resultLabel[result]}</span>` : '';
}

/**
 * Scoreboard card for one war. Countdown elements update via startCountdowns().
 * `review`: also show the pre-war prediction once the war has ended (war detail).
 */
export function warHero(war, { link = true, title = '', review = false } = {}) {
    const phase = warPhase(war);
    const total = war.teamSize * (war.attacksPerMember || 2);
    const target = phase === 'preparation' ? parseCoc(war.startTime) : phase === 'inWar' ? parseCoc(war.endTime) : null;
    const res = phase === 'ended' ? scoreResult(war.clan.stars, war.opponent.stars, war.clan.destructionPercentage, war.opponent.destructionPercentage) : null;
    const scoreClass = res === 'win' ? 'up' : res === 'loss' ? 'down' : '';
    const label = phase === 'preparation' ? 'Battle starts in' : 'Ends in';
    const predicted = phase === 'preparation' || phase === 'inWar' || (review && phase === 'ended');
    const apm = war.attacksPerMember || 2;
    const leftCount = phase === 'inWar' ? (war.clan.members || []).reduce((s, m) => s + Math.max(0, apm - (m.attacks || []).length), 0) : 0;

    return `<section class="card war-hero" aria-label="${esc(title || `War against ${war.opponent.name}`)}">
        <div class="war-hero-top">
            <div class="row-wrap">${phaseBadge(phase, war.kind, war.round)}${resultBadge(res)}${leftCount ? `<span class="badge warn" title="Attacks our members still have to use">${leftCount} attack${leftCount === 1 ? '' : 's'} left</span>` : ''}</div>
            <span class="countdown">${target ? `${label} <span data-countdown="${target.getTime()}">${countdown(target)}</span>` : fmtDate(parseCoc(war.endTime))}</span>
        </div>
        <div class="scoreboard">
            <div class="team">
                <img src="${esc(assetUrl(war.clan.badgeUrls?.small))}" alt="">
                <div class="min-w-0"><p class="team-name">${esc(war.clan.name)}</p><p class="team-sub">${war.clan.attacks || 0}/${total} attacks</p></div>
            </div>
            <div class="score">
                <p class="score-num ${scoreClass}" aria-label="Score ${war.clan.stars} to ${war.opponent.stars}">${war.clan.stars}<span class="muted" style="color:var(--muted)"> – </span>${war.opponent.stars}</p>
                <p class="score-sub">${num(war.clan.destructionPercentage, 1)}% · ${num(war.opponent.destructionPercentage, 1)}%</p>
                <p class="score-sub">${war.teamSize} v ${war.teamSize}</p>
            </div>
            <div class="team right">
                <img src="${esc(assetUrl(war.opponent.badgeUrls?.small))}" alt="">
                <div class="min-w-0"><p class="team-name">${esc(war.opponent.name)}</p><p class="team-sub">${war.opponent.attacks || 0}/${total} attacks</p></div>
            </div>
        </div>
        ${predicted ? `<div class="prob" data-prediction="${esc(war.id)}"><p class="note">${phase === 'ended' ? 'Checking the pre-war prediction…' : 'Calculating win probability…'}</p></div>` : ''}
        ${link ? `<div class="prob" style="padding-top:0;border-top:0"><a class="btn" href="#/wars/${encodeURIComponent(war.id)}">Open war details</a></div>` : ''}
    </section>`;
}

/**
 * Fills [data-prediction] placeholders after first paint (the simulation takes a moment).
 * Live wars get the current prediction plus the one made before battle day;
 * on the war page (`detailed`) the chance is also charted through the war.
 */
export function fillPredictions(root, { detailed = false } = {}) {
    const slots = root.querySelectorAll('[data-prediction]');
    if (!slots.length) return;
    setTimeout(() => {
        for (const slot of slots) {
            const war = store.wars.find(w => w.id === slot.dataset.prediction);
            if (!war || !slot.isConnected) continue;
            try {
                const phase = warPhase(war);
                const live = phase === 'ended' ? null : predictWar(war, store.wars, { sims: war.teamSize > 30 ? 1200 : 2000 });
                const pre = phase === 'inWar' || phase === 'ended' ? prewarPrediction(war, store.wars) : null;
                if (!live && !pre) { slot.innerHTML = ''; continue; }
                slot.innerHTML = live ? predictionHtml(live, war, detailed, pre) : reviewHtml(pre, war, detailed);
                if (detailed && phase !== 'preparation') drawTimeline(slot, war);
            } catch (e) {
                console.error('Prediction failed', e);
                slot.innerHTML = '<p class="note">The prediction couldn\u2019t be worked out for this war.</p>';
            }
        }
    }, 30);
}

const pc = (x) => `${Math.round(x * 100)}%`;
const verdicts = { win: 'Likely win', loss: 'Likely loss', draw: 'Likely draw' };
/** Shown when no remaining attack can change the result (predict.js decidedResult). */
const decidedVerdicts = { win: 'Win secured', draw: 'Draw certain', loss: 'Loss certain' };

const CHECK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const outcomes = [['win', 'pWin', 'w', 'Win', '--chart-good'], ['draw', 'pDraw', 'd', 'Draw', '--chart-neutral'], ['loss', 'pLoss', 'l', 'Loss', '--chart-bad']];

/** Win/draw/loss bar; `result` outlines the segment that actually happened. */
function probBar(p, { thin = false, result = null } = {}) {
    const label = outcomes.map(([k, f, , name]) => `${name} ${chance(p[f], p.decided)}`).join(', ') + (result ? `; result: ${resultLabel[result].toLowerCase()}` : '');
    return `<div class="prob-bar${thin ? ' thin' : ''}" role="img" aria-label="${label}">
            ${outcomes.map(([k, f, cls]) => p[f] > 0.005 ? `<span class="${cls}${k === result ? ' hit' : ''}" style="width:${p[f] * 100}%"></span>` : '').join('')}
        </div>`;
}

/** Legend under a bar; the actual result gets a check mark. */
function probLegend(p, result = null) {
    return `<div class="prob-legend" aria-hidden="true">
            ${outcomes.map(([k, f, , name, color]) => `<span class="${k === result ? 'hit' : ''}"><i style="background:var(${color})"></i>${name} <b>${chance(p[f], p.decided)}</b>${k === result ? CHECK : ''}</span>`).join('')}
        </div>`;
}

/** "Likely draw  74%" on the left, optional badge on the right. */
function probHead(p, right = '') {
    return `<div class="prob-head">
            <p class="prob-title">${p.decided ? decidedVerdicts[p.decided] : verdicts[p.outcome]} <span class="prob-pct">${chance(Math.max(p.pWin, p.pDraw, p.pLoss), p.decided)}</span></p>
            ${right}
        </div>`;
}

const stars = (a, b) => `<b>${a}–${b}</b>`;

/** The pre-war chances under a live prediction, kept small. */
function prewarLine(pre) {
    return `<div class="prewar">
            <div class="prob-head"><p class="prob-label">Before battle</p><p class="prob-stats">${resultLabel[pre.outcome]} ${chance(Math.max(pre.pWin, pre.pDraw, pre.pLoss))} · projected ${stars(Math.round(pre.us.mean), Math.round(pre.them.mean))}</p></div>
            ${probBar(pre, { thin: true })}
        </div>`;
}

export function predictionHtml(p, war, detailed, pre = null) {
    const phase = warPhase(war);
    return `${probHead(p)}
        ${probBar(p)}
        ${probLegend(p)}
        <p class="prob-stats">Projected ${stars(Math.round(p.us.mean), Math.round(p.them.mean))} stars</p>
        ${pre && phase === 'inWar' ? prewarLine(pre) : ''}
        ${detailed ? `<div data-timeline></div>${explainHtml(p, war)}` : ''}`;
}

/** Ended war: what we predicted before battle day against what happened. */
function reviewHtml(pre, war, detailed) {
    const result = warResult(war);
    const called = pre.outcome === result;
    const badge = called
        ? `<span class="badge win" title="The result was the most likely one before battle">${CHECK}Called it</span>`
        : '<span class="badge warn" title="The result was not the most likely one before battle">Upset</span>';
    return `<p class="prob-label">Before battle</p>
        ${probHead(pre, badge)}
        ${probBar(pre, { result })}
        ${probLegend(pre, result)}
        <p class="prob-stats">Projected ${stars(Math.round(pre.us.mean), Math.round(pre.them.mean))} · Final ${stars(war.clan.stars, war.opponent.stars)}</p>
        ${detailed ? `<div data-timeline></div>${explainHtml(pre, war)}` : ''}`;
}

function explainHtml(p, war) {
    const phase = warPhase(war);
    const i = p.inputs, cal = p.calibration;
    const skillChange = (f) => Math.abs(f.now - f.before) < 0.01 ? 'no change yet' : `${f.before.toFixed(2)} → ${f.now.toFixed(2)}`;
    const signedSkill = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}`;
    const kindText = { log: 'with a public war log', record: 'with a private war log but a full record', typical: 'without a public war log', none: 'with no history' }[i.theirKind];
    return `
        <details class="disclosure" style="margin-top:12px">
            <summary>How this is calculated</summary>
            <div class="stack" style="gap:10px">
                <p class="note">Every remaining attack is simulated ${war.teamSize > 30 ? '1,200' : '2,000'} times. Each attack's stars depend on the attacker's skill, the Town Hall gap to the target and how often that side uses its attacks. Every run also draws each clan's form from its recent wars, so good and bad days (and perfect clears that end in draws) show up as often as they really happen. Stars already on the board are kept${phase === 'preparation' ? ' (none yet: it’s preparation day)' : ''}.</p>
                <p class="note"><b>As the war goes on</b> the prediction updates from the attacks made so far: each clan's form is re-weighted by how well it explains them, each attacker's skill moves toward how they're doing, and attacks not made yet count for less as battle day runs out, unless the clan may be saving them for a late push (both are weighed by how well they fit the pace so far, and each simulation picks one, so a comeback by a clan that attacks at the last minute stays possible)${i.attackCurveWars ? ` (the pace comes from ${i.attackCurveWars} earlier war${i.attackCurveWars === 1 ? '' : 's'} recorded hour by hour)` : ''}.</p>
                <div class="table-wrap"><table class="table">
                    <thead><tr><th scope="col"></th><th scope="col" class="num">Us</th><th scope="col" class="num">Opponent</th></tr></thead>
                    <tbody>
                        <tr><td>Skill (expected stars vs. equal TH)</td><td class="num">${i.ourSkill.toFixed(2)}</td><td class="num">${i.theirSkill.toFixed(2)}</td></tr>
                        ${i.ourForm.attacks || i.theirForm.attacks ? `<tr><td>Form from attacks in this war</td><td class="num">${skillChange(i.ourForm)}</td><td class="num">${skillChange(i.theirForm)}</td></tr>` : ''}
                        <tr><td>Attack usage</td><td class="num">${pc(i.ourUsage)}</td><td class="num">${pc(i.theirUsage)}</td></tr>
                        <tr><td>Average Town Hall</td><td class="num">${i.ourAvgTh.toFixed(1)}</td><td class="num">${i.theirAvgTh.toFixed(1)}</td></tr>
                        <tr><td>Projected stars (80% range)</td><td class="num">${Math.round(p.us.mean)} (${p.us.lo}–${p.us.hi})</td><td class="num">${Math.round(p.them.mean)} (${p.them.lo}–${p.them.hi})</td></tr>
                        <tr><td>Projected destruction</td><td class="num">${p.us.dest.toFixed(1)}%</td><td class="num">${p.them.dest.toFixed(1)}%</td></tr>
                    </tbody>
                </table></div>
                <p class="note"><b>Us:</b> ${esc(i.ourSource)}${i.ourAttacksTracked ? `; each member adjusted up or down by their tracked attacks (${i.ourAttacksTracked} so far), allowing for the Town Halls they hit` : ''}. <b>Opponent:</b> ${esc(i.theirSource)}.</p>
                ${cal ? `<p class="note"><b>Learning from past predictions:</b> ${cal.wars
                    ? `checked against ${cal.wars} earlier tracked war${cal.wars === 1 ? '' : 's'}, the model corrects our level by ${signedSkill(cal.us)}${cal.themWars
                        ? `, from ${cal.themWars} opponent${cal.themWars === 1 ? '' : 's'} ${kindText}, theirs by ${signedSkill(cal.them)}`
                        : ` and leaves theirs as is (no earlier opponent ${kindText} to learn from yet)`}. Corrections grow as more wars confirm them.`
                    : 'no earlier tracked wars to learn from yet; corrections start after the first one ends.'}</p>` : ''}
            </div>
        </details>`;
}

/** Replays already worked out this visit, by war and number of attacks. */
const timelines = new Map();

/** Charts win/draw/loss chances through the war (computed in the background). */
function drawTimeline(slot, war) {
    const box = slot.querySelector('[data-timeline]');
    if (!box) return;
    const key = `${war.id}:${(war.clan.attacks || 0) + (war.opponent.attacks || 0)}:${warPhase(war)}`;
    box.innerHTML = '<p class="note" style="margin-top:12px" aria-live="polite">Replaying the war attack by attack… <span data-progress></span></p>';
    const progress = box.querySelector('[data-progress]');
    // A replay keeps running if you leave the page, so coming back shows it straight away.
    const run = timelines.get(key) || predictionTimeline(war, store.wars, {
        onProgress: (f) => { if (progress.isConnected) progress.textContent = `${Math.round(f * 100)}%`; }
    });
    timelines.set(key, run);
    run.then(points => {
        if (!points) { timelines.delete(key); return; }
        if (!box.isConnected) return;
        const ended = points[points.length - 1].result;
        const series = points.filter(x => x.p);
        if (series.length < 2) { box.innerHTML = ''; return; }
        const timeOf = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
        const first = series[0].p, last = series[series.length - 1].p;
        const summary = `Win chance ${chance(first.pWin)} before battle, ${chance(last.pWin, last.decided)} ${ended ? `after ${series[series.length - 1].k} attacks; result: ${resultLabel[ended].toLowerCase()}` : 'now'}.`;
        box.innerHTML = `<div style="margin-top:14px">
                <p class="card-title" style="font-size:14px">Chances through the war</p>
                <p class="note">${war.timeline?.length ? 'Replayed attack by attack against the hourly snapshots.' : 'Replayed attack by attack; times are estimated (hourly snapshots are recorded from now on).'}</p>
                <div class="chart-box sm" style="margin-top:8px"><canvas role="img" aria-label="${esc(summary)}"></canvas></div>
            </div>`;
        const pct100 = (k) => series.map(x => Math.round(x.p[k] * 1000) / 10);
        const area = (label, data, color, fill) => ({ label, data, borderColor: color, backgroundColor: color + '99', borderWidth: 1.5, fill, pointRadius: 0, pointHoverRadius: 3, tension: 0.2 });
        chart(box.querySelector('canvas'), {
            type: 'line',
            data: {
                labels: series.map(x => x.k === 0 ? 'Start' : `${x.k}`),
                datasets: [area('Win', pct100('pWin'), cssVar('--chart-good'), 'origin'), area('Draw', pct100('pDraw'), cssVar('--chart-neutral'), '-1'), area('Loss', pct100('pLoss'), cssVar('--chart-bad'), '-1')]
            },
            options: {
                scales: {
                    x: { grid: { display: false }, title: { display: true, text: 'Attacks made' }, ticks: { maxTicksLimit: 8, maxRotation: 0 } },
                    y: { stacked: true, min: 0, max: 100, ticks: { stepSize: 25, callback: (v) => `${v}%` } }
                },
                plugins: { tooltip: { callbacks: {
                    title: (items) => { const x = series[items[0].dataIndex]; return x.k === 0 ? 'Before battle' : `After ${x.k} attacks · ${timeOf(x.t)}${war.timeline?.length ? '' : ' (est.)'}`; },
                    label: (item) => `${item.dataset.label} ${item.parsed.y}%`
                } } }
            }
        });
    }).catch(e => {
        console.error('War replay failed', e);
        timelines.delete(key);
        if (box.isConnected) box.innerHTML = '<p class="note" style="margin-top:12px">The replay couldn\u2019t be worked out. Reload the page to try again.</p>';
    });
}

/** Pre-war predictions for ended tracked wars, newest first: [{ war, pre, result }] (computed in the background). */
export async function predictionRecord(wars, { limit = 10, cancelled = () => false } = {}) {
    const list = wars.filter(w => warPhase(w) === 'ended').sort((a, b) => b.startTime.localeCompare(a.startTime)).slice(0, limit);
    const out = [];
    for (const war of list) {
        await yieldToPage();
        if (cancelled()) return null;
        const pre = prewarPrediction(war, store.wars);
        if (pre) out.push({ war, pre, result: warResult(war) });
    }
    return out;
}

/**
 * How the pre-war predictions in `rows` (from predictionRecord) did: right calls,
 * Brier score (squared error of the three chances; 0 is perfect, a third each scores 0.67)
 * and the average chance given to what actually happened.
 */
export function recordAccuracy(rows) {
    const n = rows.length;
    if (!n) return { n, hits: 0, brier: null, given: null };
    const hits = rows.filter(r => r.pre.outcome === r.result).length;
    const brier = rows.reduce((s, { pre, result }) => s
        + (pre.pWin - (result === 'win')) ** 2 + (pre.pDraw - (result === 'draw')) ** 2 + (pre.pLoss - (result === 'loss')) ** 2, 0) / n;
    const given = rows.reduce((s, { pre, result }) => s + ({ win: pre.pWin, draw: pre.pDraw, loss: pre.pLoss }[result] ?? 0), 0) / n;
    return { n, hits, brier, given };
}

/** Ticks every [data-countdown] once a second; returns a stop function. */
export function startCountdowns(root) {
    const tick = () => root.querySelectorAll('[data-countdown]').forEach(el => {
        el.textContent = countdown(new Date(+el.dataset.countdown));
    });
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
}

/** One line of war history (links to detail when we tracked the war). */
export function warRow(e) {
    const date = fmtDate(parseCoc(e.endTime));
    // War-log CWL entries are whole-season totals, not single wars.
    const opp = e.opponent?.name ? esc(e.opponent.name) : (e.kind === 'cwl' ? 'CWL season total' : 'Unknown');
    const status = e.phase === 'preparation' || e.phase === 'inWar' ? phaseBadge(e.phase) : resultBadge(e.result) || (e.phase === 'unconfirmed' ? '<span class="badge warn">Unconfirmed</span>' : '');
    const inner = `
        <img class="th-sm" src="${esc(assetUrl(e.opponent?.badgeUrls?.small))}" alt="" ${e.opponent?.badgeUrls?.small ? '' : 'style="visibility:hidden"'}>
        <div class="li-main">
            <p class="li-title">${opp}</p>
            <p class="li-sub">${date} · ${e.teamSize} v ${e.teamSize}${e.kind === 'cwl' ? (e.id ? ` · CWL${e.round ? ` R${e.round}` : ''}` : ' · all 7 rounds') : ''}</p>
        </div>
        <div class="result-col">
            <p class="war-score">${e.clanStars ?? '—'} – ${e.oppStars ?? '—'}</p>
            <div style="margin-top:2px">${status}</div>
        </div>`;
    if (e.id) return `<a class="war-row" href="#/wars/${encodeURIComponent(e.id)}">${inner}</a>`;
    // A CWL season total opens that season's rounds when they were tracked.
    const season = e.kind === 'cwl' ? `${e.endTime.slice(0, 4)}-${e.endTime.slice(4, 6)}` : null;
    if (season && store.cwl.some(s => s.season === season)) return `<a class="war-row" href="#/cwl/${season}">${inner}</a>`;
    return `<div class="war-row">${inner}</div>`;
}
