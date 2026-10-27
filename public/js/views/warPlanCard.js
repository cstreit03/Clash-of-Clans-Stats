/**
 * War plan card on the war page: who attacks which enemy base, who sat the war
 * out and the rule settings. Plans are private to the clan: signed-in clan
 * members can read them; Leaders and Co-Leaders can edit them (once a war has
 * ended, only the Leader), and saves go to the Worker for the whole clan.
 */
import { store, saveWarPlan, loadWarPlans, reloadWarPlan } from '../store.js';
import { esc, warPhase, timeAgo, fmtDate } from '../util.js';
import { seg, bindToggle } from '../ui.js';
import { effectivePlan, baseOwners, mirrorOwners, shiftOwners, ownersToAssignments, targetsByAttacker, planSummary, byPos } from '../warPlan.js';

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
    const ourAt = new Map(ours.map(m => [m.mapPosition, m])), theirAt = new Map(theirs.map(e => [e.mapPosition, e]));
    const plainMirror = mirrorOwners(war, []);
    const label = (m) => m ? `#${m.mapPosition} ${m.name}` : '';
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
    let dirty = false, open = false;

    const setStatus = (text, tone = '') => {
        const el = $('[data-plan-status]');
        el.textContent = text;
        el.className = `note plan-status ${tone}`;
    };
    const changed = (focus) => {
        if (!dirty) setStatus('Unsaved changes.');
        dirty = true;
        draw(focus);
    };

    const targetsTable = (editing) => {
        const owners = baseOwners(war, draft);
        const targets = targetsByAttacker(owners);
        const mirror = mirrorOwners(war, draft.optedOut);
        const out = new Set(draft.optedOut);
        const active = ours.filter(m => !out.has(m.tag));
        const posOf = (tag) => theirs.find(e => e.tag === tag)?.mapPosition;
        const rows = Array.from({ length: war.teamSize }, (_, i) => {
            const m = ourAt.get(i + 1), e = theirAt.get(i + 1);
            const owner = e ? owners.get(e.tag) : null;
            const ownerM = ours.find(x => x.tag === owner);
            const moved = owner && owner !== plainMirror.get(e.tag);
            const canBeEmpty = draft.strategy === 'custom' || !mirror.get(e?.tag);
            const ownerCell = !e ? '—' : editing
                ? `<select class="select" data-owner="${esc(e.tag)}" aria-label="Assigned attacker for base #${e.mapPosition} ${esc(e.name)}">
                    ${canBeEmpty ? `<option value="" ${owner ? '' : 'selected'}>Nobody</option>` : ''}
                    ${active.map(a => `<option value="${esc(a.tag)}" ${a.tag === owner ? 'selected' : ''}>${esc(label(a))}</option>`).join('')}</select>`
                : ownerM ? `${esc(label(ownerM))}${moved ? ' <span class="badge prep">Reassigned</span>' : ''}` : '<span class="badge warn">Nobody</span>';
            const optCell = !m ? '' : editing
                ? `<input type="checkbox" class="check-input" data-opt="${esc(m.tag)}" ${out.has(m.tag) ? 'checked' : ''} aria-label="${esc(m.name)} opted out">`
                : out.has(m.tag) ? '<span class="badge warn">Opted out</span>' : '<span class="muted">—</span>';
            const mine = m && !out.has(m.tag) ? (targets.get(m.tag) || []).map(t => `#${posOf(t)}`).join(', ') : '';
            return `<tr>
                <td class="num">${i + 1}</td>
                <td class="name">${m ? esc(m.name) : '—'}</td>
                <td class="center">${optCell}</td>
                <td>${m && out.has(m.tag) ? '<span class="muted">—</span>' : mine || '<span class="down">None</span>'}</td>
                <td>${e ? `${esc(e.name)} <span class="muted">· TH${e.townhallLevel}</span>` : '—'}</td>
                <td>${ownerCell}</td>
            </tr>`;
        }).join('');
        return `<div class="table-wrap"><table class="table plan-table">
            <caption class="sr-only">Targets by map position</caption>
            <thead><tr><th scope="col" class="num">Pos</th><th scope="col">Our member</th><th scope="col" class="center">Opted out</th><th scope="col">Their targets</th><th scope="col">Enemy base</th><th scope="col">Assigned to</th></tr></thead>
            <tbody>${rows}</tbody></table></div>`;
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
                            ${seg('planStrategy', 'Strategy', [{ value: 'mirror', label: 'Mirror' }, { value: 'custom', label: 'Custom' }], draft.strategy)}
                            <label class="field"><span>Open to anyone with hours left</span>
                                <input class="input input-num" type="number" min="0" max="24" step="0.5" data-rule="openHoursLeft" value="${esc(draft.rules.openHoursLeft)}"></label>
                            <label class="check"><input type="checkbox" class="check-input" data-rule="cleanupSecondAttackOnly" ${draft.rules.cleanupSecondAttackOnly ? 'checked' : ''}>Clean-up with second attacks only</label>
                        </div>
                        <p class="note">${draft.strategy === 'mirror'
                            ? 'Mirror: everyone takes the enemy base at their own position. Tick who is opted out, then pick who takes their base, or use “Shift targets” to move everyone below them up one.'
                            : 'Custom: pick the attacker for every enemy base. Bases set to “Nobody” have no assigned attacker.'}</p>` : ''}
                    ${targetsTable(editing)}
                    ${editing ? `<div class="row-wrap">
                            <button type="button" class="btn btn-primary" data-plan-act="save">Save plan</button>
                            ${draft.strategy === 'mirror' && draft.optedOut.length ? '<button type="button" class="btn" data-plan-act="shift">Shift targets</button>' : ''}
                            ${Object.keys(draft.assignments).length ? `<button type="button" class="btn" data-plan-act="clear">${draft.strategy === 'mirror' ? 'Back to plain mirror' : 'Clear all targets'}</button>` : ''}
                            ${dirty ? '<button type="button" class="btn" data-plan-act="undo">Undo changes</button>' : ''}
                            <button type="button" class="btn" data-plan-act="defaults">Use these rules by default</button>
                        </div>` : ''}
                </div>
            </details>`;
        $('[data-plan-signin]').textContent = editing ? `Editing as ${store.session.name}.`
            : role() === 'coLeader' ? 'This war has ended, so only the Leader can change its plan.'
            : 'Only Leaders and Co-Leaders can edit war plans.';
        bindToggle(card, 'planStrategy', v => {
            const owners = baseOwners(war, draft);
            draft.strategy = v;
            draft.assignments = ownersToAssignments(war, draft, owners);
            changed(`[data-seg="planStrategy"] [data-value="${v}"]`);
        });
        if (focus) card.querySelector(focus)?.focus();
    };

    // All controls are re-rendered on change, so listen once on the card.
    card.addEventListener('toggle', (e) => { if (e.target.matches('[data-plan-details]')) open = e.target.open; }, true);
    card.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.opt) {
            const owners = baseOwners(war, draft);
            draft.optedOut = t.checked ? [...draft.optedOut, t.dataset.opt] : draft.optedOut.filter(x => x !== t.dataset.opt);
            // Opting out frees the member's bases; opting back in returns their mirror base.
            for (const [b, a] of owners) if (a === t.dataset.opt) owners.set(b, null);
            const back = !t.checked && draft.strategy === 'mirror' && theirAt.get(ours.find(m => m.tag === t.dataset.opt)?.mapPosition);
            if (back) owners.set(back.tag, t.dataset.opt);
            draft.assignments = ownersToAssignments(war, draft, owners);
            changed(`[data-opt="${t.dataset.opt}"]`);
        } else if (t.dataset.owner) {
            const owners = baseOwners(war, draft);
            owners.set(t.dataset.owner, t.value || null);
            draft.assignments = ownersToAssignments(war, draft, owners);
            changed(`[data-owner="${t.dataset.owner}"]`);
        } else if (t.dataset.rule === 'cleanupSecondAttackOnly') {
            draft.rules = { ...draft.rules, cleanupSecondAttackOnly: t.checked };
            changed(`[data-rule="cleanupSecondAttackOnly"]`);
        } else if (t.dataset.rule === 'openHoursLeft') {
            const v = parseFloat(t.value);
            if (Number.isNaN(v) || v < 0 || v > 24) { setStatus('Hours left must be between 0 and 24.', 'down'); return; }
            draft.rules = { ...draft.rules, openHoursLeft: v };
            changed(`[data-rule="openHoursLeft"]`);
        }
    });
    card.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-plan-act]');
        if (!btn) return;
        const act = btn.dataset.planAct;
        if (act === 'shift') {
            draft.assignments = ownersToAssignments(war, draft, shiftOwners(war, draft.optedOut));
            changed('[data-plan-act="shift"]');
        } else if (act === 'clear') {
            draft.assignments = {};
            changed('[data-plan-act="save"]');
        } else if (act === 'undo') {
            draft = effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults);
            dirty = false;
            setStatus('Changes undone.');
            draw('[data-plan-act="save"]');
        } else if (act === 'save' || act === 'defaults') {
            btn.disabled = true;
            setStatus('Saving…');
            try {
                if (act === 'save') {
                    const { strategy, optedOut, assignments, rules } = draft;
                    const saved = await saveWarPlan(war.id, { strategy, optedOut, assignments, rules });
                    draft = effectivePlan(saved, store.warPlans.defaults);
                    dirty = false;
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
                draft = effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults);
                dirty = false;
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
