/**
 * War plan card on the war page: who attacks which enemy base, who sat the war
 * out and the rule settings. Plans are private to the clan: signed-in clan
 * members can read them; Leaders and Co-Leaders can edit them (once a war has
 * ended, only the Leader), and saves go to the Worker for the whole clan.
 */
import { store, saveWarPlan, loadWarPlans, reloadWarPlan } from '../store.js';
import { esc, warPhase, timeAgo, fmtDate } from '../util.js';
import { effectivePlan, baseOwners, mirrorOwners, shiftOwners, planFromOwners, targetsByAttacker, planSummary, byPos, MAX_TARGETS } from '../warPlan.js';

export function planCardHtml(war) {
    return `<section class="card" aria-labelledby="plan-h" data-plan-card>
        <div class="card-head">
            <div><h2 class="card-title" id="plan-h">War plan</h2><p class="card-sub" data-plan-sub></p></div>
            ${warPhase(war) !== 'preparation' ? `<a class="btn no-print" href="#/reports/war-plan/${encodeURIComponent(war.id)}">Check violations</a>` : ''}
        </div>
        <div class="stack" style="gap:12px" data-plan-body></div>
        <p class="note plan-status" role="status" aria-live="polite" data-plan-status></p>
        <p class="note no-print" data-plan-signin style="margin-top:12px"></p>
    </section>`;
}

const rulesText = (r) => `First attack on your own base. Anyone may attack a base its assigned attacker hasn't hit once ${esc(r.openHoursLeft)} hours or fewer are left. A base its attacker hit without three stars can be cleaned up${r.cleanupSecondAttackOnly ? ' with a second attack' : ''}. Anything else is a violation.`;

/** Shown instead of the plan when it can't be read: signed out, not a clan member, loading or failed. */
export function plansLockedHtml(state) {
    if (state === 'loading' || state === 'unloaded') return '<p class="note">Loading war plans…</p>';
    if (state === 'forbidden') return '<p class="note">War plans are only for current clan members, and your account\'s player isn\'t in the clan right now.</p>';
    if (state === 'error') return '<p class="note">Couldn\'t load war plans. Use the reload button at the top to try again.</p>';
    return '<p class="note"><a href="#/account">Sign in as a clan member to see war plans.</a> Who attacks which base is only shared inside the clan.</p>';
}

/** store.warPlansState, treating a missing session as signed out. */
export const plansState = () => store.session ? store.warPlansState : 'signedOut';

export function mountPlanCard(root, war) {
    const card = root.querySelector('[data-plan-card]');
    if (!card) return;
    const $ = (s) => card.querySelector(s);
    const state = plansState();
    if (state !== 'ok') {
        $('[data-plan-sub]').textContent = 'Private to clan members';
        $('[data-plan-body]').innerHTML = plansLockedHtml(state);
        $('[data-plan-signin]').textContent = '';
        // Signed in but not loaded yet (e.g. just signed in): load, then show the plan.
        if (state === 'unloaded' || state === 'loading') {
            loadWarPlans().then(() => { if (card.isConnected) mountPlanCard(root, war); });
        }
        return;
    }
    const ours = byPos(war.clan.members), theirs = byPos(war.opponent.members);
    const enemy = new Map(theirs.map(e => [e.tag, e]));
    const member = new Map(ours.map(m => [m.tag, m]));
    // Plans of ended wars: only the Leader may change them (the Worker enforces it too).
    const ended = () => ['ended', 'unconfirmed'].includes(warPhase(war));
    const role = () => store.session?.role;
    const canEdit = () => role() === 'leader' || (role() === 'coLeader' && !ended());
    const savedNote = () => {
        const stored = store.warPlans.plans[war.id];
        if (!stored) return '<p class="note">No plan saved for this war yet: everyone attacks their mirror base and nobody is opted out.</p>';
        if (stored.frozen) return '<p class="note">No plan was saved for this war. It keeps the default rules it ended with: mirror, nobody opted out.</p>';
        const when = stored.updatedAt ? `<span title="${esc(fmtDate(new Date(stored.updatedAt)))}">${esc(timeAgo(stored.updatedAt))}</span>` : '';
        return `<p class="note" data-plan-saved>Saved${stored.updatedBy?.name ? ` by <b>${esc(stored.updatedBy.name)}</b>` : ''}${when ? `, ${when}` : ''}.</p>`;
    };

    let draft = effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults);
    // The editor works on "who has which base" and turns it back into a plan on every change.
    let owners = baseOwners(war, draft);
    let dirty = false, open = false, picking = null;

    const setStatus = (text, tone = '') => {
        const el = $('[data-plan-status]');
        el.textContent = text;
        el.className = `note plan-status ${tone}`;
    };
    const commit = (focus) => {
        Object.assign(draft, planFromOwners(war, draft.optedOut, owners));
        if (!dirty) setStatus('Unsaved changes.');
        dirty = true;
        draw(focus);
    };
    const reset = (plan) => { draft = plan; owners = baseOwners(war, draft); };

    const baseText = (e) => `#${e.mapPosition} ${esc(e.name)} <span class="muted">· TH${e.townhallLevel}</span>`;
    const chip = (e) => `<span class="tp-chip">${baseText(e)}</span>`;

    /** The list of enemy bases under a member's row: pick one or two; bases someone else has are disabled. */
    const pickerPanel = (m, mine) => {
        const full = mine.length >= MAX_TARGETS;
        const options = theirs.map(e => {
            const owner = owners.get(e.tag);
            const checked = owner === m.tag;
            const other = owner && !checked ? member.get(owner) : null;
            const disabled = !!other || (full && !checked);
            const note = other ? `Taken by #${other.mapPosition} ${esc(other.name)}` : e.mapPosition === m.mapPosition ? 'Mirror base' : owner ? '' : 'Free';
            return `<label class="tp-option${disabled ? ' disabled' : ''}${checked ? ' on' : ''}">
                <input type="checkbox" class="check-input" data-pick="${esc(e.tag)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
                <span class="tp-text"><span class="tp-label">${baseText(e)}</span>${note ? `<span class="tp-note">${note}</span>` : ''}</span>
            </label>`;
        }).join('');
        return `<fieldset class="tp-panel" id="tp-${esc(m.tag.slice(1))}">
                <legend class="tp-legend">Targets for #${m.mapPosition} ${esc(m.name)} <span class="muted">· up to ${MAX_TARGETS} (${mine.length} picked)</span></legend>
                <div class="tp-options">${options}</div>
                <button type="button" class="btn" data-plan-act="done">Done</button>
            </fieldset>`;
    };

    const targetsTable = (editing) => {
        const targets = targetsByAttacker(owners);
        const out = new Set(draft.optedOut);
        const rows = ours.map(m => {
            const mine = (targets.get(m.tag) || []).map(t => enemy.get(t)).sort((a, b) => a.mapPosition - b.mapPosition);
            const isOut = out.has(m.tag);
            const optCell = editing
                ? `<label class="plan-opt"><input type="checkbox" class="check-input" data-opt="${esc(m.tag)}" ${isOut ? 'checked' : ''}><span class="plan-opt-text">Opted out</span><span class="sr-only"> (${esc(m.name)})</span></label>`
                : isOut ? '<span class="badge warn">Opted out</span>' : '';
            const chips = isOut ? '<span class="muted">Sitting out</span>'
                : mine.length ? mine.map(chip).join('') : '<span class="down">No target</span>';
            const pick = editing && !isOut
                ? `<button type="button" class="btn btn-sm" data-plan-act="pick" data-member="${esc(m.tag)}" aria-expanded="${picking === m.tag}" aria-controls="tp-${esc(m.tag.slice(1))}">${picking === m.tag ? 'Close' : mine.length ? 'Change' : 'Choose'}</button>`
                : '';
            return `<li class="plan-row${isOut ? ' out' : ''}${picking === m.tag ? ' open' : ''}">
                <span class="plan-pos">${m.mapPosition}</span>
                <span class="plan-member">${esc(m.name)} <span class="muted">· TH${m.townhallLevel}</span></span>
                <span class="plan-optcell">${optCell}</span>
                <span class="plan-targets"><span class="tp-chips">${chips}</span>${pick}</span>
                ${picking === m.tag && !isOut ? pickerPanel(m, mine) : ''}
            </li>`;
        }).join('');
        const free = theirs.filter(e => !owners.get(e.tag));
        return `<div class="plan-list">
                <div class="plan-head" aria-hidden="true"><span>Pos</span><span>Our member</span><span>Opted out</span><span>Targets</span></div>
                <ol class="plan-rows" aria-label="Our line-up and each member's targets">${rows}</ol>
            </div>
            ${free.length ? `<p class="note"><span class="badge warn">${free.length} without an attacker</span> ${free.map(e => baseText(e)).join(', ')}</p>` : ''}`;
    };

    const draw = (focus) => {
        const editing = canEdit();
        $('[data-plan-sub]').textContent = planSummary(war, draft);
        $('[data-plan-body]').innerHTML = `
            ${savedNote()}
            <details class="disclosure" data-plan-details ${open ? 'open' : ''}>
                <summary>${editing ? 'Edit targets and rules' : 'Targets and rules'}</summary>
                <div class="stack" style="gap:12px">
                    <p class="note">${rulesText(draft.rules)}</p>
                    ${editing ? `<div class="controls">
                            <label class="field"><span>Open to anyone with hours left</span>
                                <input class="input input-num" type="number" min="0" max="24" step="0.5" data-rule="openHoursLeft" value="${esc(draft.rules.openHoursLeft)}"></label>
                            <label class="check"><input type="checkbox" class="check-input" data-rule="cleanupSecondAttackOnly" ${draft.rules.cleanupSecondAttackOnly ? 'checked' : ''}>Clean-up with second attacks only</label>
                        </div>
                        <p class="note">Everyone starts on their mirror base. Tick who is opted out (their bases are freed), then give the free bases to someone with “Choose”, or use “Shift targets” to move everyone below an opted-out member up one. Each member can have up to ${MAX_TARGETS} targets, and each enemy base one attacker.</p>` : ''}
                    ${targetsTable(editing)}
                    ${editing ? `<div class="row-wrap">
                            <button type="button" class="btn btn-primary" data-plan-act="save">Save plan</button>
                            ${draft.optedOut.length ? '<button type="button" class="btn" data-plan-act="shift">Shift targets</button>' : ''}
                            <button type="button" class="btn" data-plan-act="mirror">Reset to mirror</button>
                            ${dirty ? '<button type="button" class="btn" data-plan-act="undo">Undo changes</button>' : ''}
                            <button type="button" class="btn" data-plan-act="defaults">Use these rules by default</button>
                        </div>` : ''}
                </div>
            </details>`;
        $('[data-plan-signin]').textContent = editing ? `Editing as ${store.session.name}.`
            : role() === 'coLeader' ? 'This war has ended, so only the Leader can change its plan.'
            : 'Only Leaders and Co-Leaders can edit war plans.';
        if (focus) card.querySelector(focus)?.focus();
    };

    // All controls are re-rendered on change, so listen once on the card.
    card.addEventListener('toggle', (e) => { if (e.target.matches('[data-plan-details]')) open = e.target.open; }, true);
    card.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.opt) {
            const tag = t.dataset.opt;
            draft.optedOut = t.checked ? [...draft.optedOut, tag] : draft.optedOut.filter(x => x !== tag);
            // Opting out frees the member's bases; opting back in returns their mirror base if it's free.
            if (t.checked) {
                for (const [b, a] of owners) if (a === tag) owners.set(b, null);
                if (picking === tag) picking = null;
            } else {
                const mirror = theirs.find(x => x.mapPosition === member.get(tag)?.mapPosition);
                if (mirror && !owners.get(mirror.tag)) owners.set(mirror.tag, tag);
            }
            commit(`[data-opt="${tag}"]`);
        } else if (t.dataset.pick) {
            owners.set(t.dataset.pick, t.checked ? picking : null);
            commit(`[data-pick="${t.dataset.pick}"]`);
        } else if (t.dataset.rule === 'cleanupSecondAttackOnly') {
            draft.rules = { ...draft.rules, cleanupSecondAttackOnly: t.checked };
            commit(`[data-rule="cleanupSecondAttackOnly"]`);
        } else if (t.dataset.rule === 'openHoursLeft') {
            const v = parseFloat(t.value);
            if (Number.isNaN(v) || v < 0 || v > 24) { setStatus('Hours left must be between 0 and 24.', 'down'); return; }
            draft.rules = { ...draft.rules, openHoursLeft: v };
            commit(`[data-rule="openHoursLeft"]`);
        }
    });
    card.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && picking && e.target.closest('.tp-panel, [data-plan-act="pick"]')) {
            const tag = picking;
            picking = null;
            draw(`[data-plan-act="pick"][data-member="${tag}"]`);
        }
    });
    card.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-plan-act]');
        if (!btn) return;
        const act = btn.dataset.planAct;
        if (act === 'pick') {
            const tag = btn.dataset.member;
            picking = picking === tag ? null : tag;
            draw(picking ? `#tp-${tag.slice(1)} input:not(:disabled)` : `[data-plan-act="pick"][data-member="${tag}"]`);
        } else if (act === 'done') {
            const tag = picking;
            picking = null;
            draw(`[data-plan-act="pick"][data-member="${tag}"]`);
        } else if (act === 'shift') {
            owners = shiftOwners(war, draft.optedOut);
            picking = null;
            commit('[data-plan-act="shift"]');
        } else if (act === 'mirror') {
            owners = mirrorOwners(war, draft.optedOut);
            picking = null;
            commit('[data-plan-act="mirror"]');
        } else if (act === 'undo') {
            reset(effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults));
            dirty = false;
            picking = null;
            setStatus('Changes undone.');
            draw('[data-plan-act="save"]');
        } else if (act === 'save' || act === 'defaults') {
            btn.disabled = true;
            setStatus('Saving…');
            try {
                if (act === 'save') {
                    const { strategy, optedOut, assignments, rules } = draft;
                    const saved = await saveWarPlan(war.id, { strategy, optedOut, assignments, rules });
                    reset(effectivePlan(saved, store.warPlans.defaults));
                    dirty = false;
                    picking = null;
                    setStatus('Plan saved for the whole clan.', 'up');
                } else {
                    await saveWarPlan('defaults', { rules: draft.rules });
                    setStatus('Default rules saved: wars that haven\'t ended and have no saved plan use them.', 'up');
                }
                draw(`[data-plan-act="${act}"]`);
            } catch (err) {
                const why = err.status === 401 ? 'you are signed out. Sign in again and retry.' : err.message;
                setStatus(`Not saved: ${why}`, 'down');
                if (err.status === 409) {
                    // Someone else saved first: offer their version (this discards the edits here).
                    const reload = document.createElement('button');
                    reload.type = 'button';
                    reload.className = 'btn';
                    reload.dataset.planAct = 'reload';
                    reload.textContent = 'Load the latest plan';
                    $('[data-plan-status]').append(' ', reload);
                }
                btn.disabled = false;
            }
        } else if (act === 'reload') {
            btn.disabled = true;
            try {
                await reloadWarPlan(war.id);
                reset(effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults));
                dirty = false;
                picking = null;
                setStatus('Loaded the latest plan. Your unsaved changes were discarded.');
                draw('[data-plan-act="save"]');
            } catch (err) {
                setStatus(`${err.message}. Use the reload button at the top.`, 'down');
                btn.disabled = false;
            }
        }
    });
    draw();
}
