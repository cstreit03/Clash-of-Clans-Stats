/**
 * War plan card on the war page: who attacks which enemy base, who sat the war
 * out and the rule settings. Plans are private to the clan: signed-in clan
 * members can read them; Leaders and Co-Leaders can edit them (once a war has
 * ended, only the Leader), and saves go to the Worker for the whole clan.
 */
import { store, saveWarPlan, loadWarPlans, reloadWarPlan } from '../store.js';
import { esc, warPhase, timeAgo, fmtDate, parseCoc } from '../util.js';
import { effectivePlan, baseOwners, moveSelected, mirrorSelected, dropForOptOuts, sameOwners, planFromOwners, targetsByAttacker, planSummary, planMessage, byPos, MAX_TARGETS } from '../warPlan.js';
import { memberOdds } from '../predict.js';

/** New sign-ups wait this long before editing (matches NEW_LINK_WAIT in worker/plans.js). */
const NEW_LINK_WAIT = 60 * 60_000;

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
    // Each member's chances against each enemy base, from the war predictor's member model.
    let odds = null;
    try { odds = memberOdds(war); } catch (err) { console.warn('War plan odds unavailable', err); }
    /** How hard enemy base `e` is for member `m`: a label, a tone and the numbers behind it. */
    const fit = (m, e) => {
        const shift = e.mapPosition - m.mapPosition;
        const where = shift === 0 ? 'mirror' : `${Math.abs(shift)} ${shift > 0 ? 'down' : 'up'}`;
        const d = m.townhallLevel - e.townhallLevel;
        const th = `TH${e.townhallLevel}${d === 0 ? ' (same)' : ` (${Math.abs(d)} ${d > 0 ? 'below' : 'above'} TH${m.townhallLevel})`}`;
        const best = e.bestOpponentAttack;
        const taken = best ? (best.stars === 3 ? 'already 3★' : `${best.stars}★ ${best.destructionPercentage}% so far`) : '';
        const o = odds?.(m.tag, m.townhallLevel, e.townhallLevel);
        if (!o) {
            const [label, tone] = d >= 0 ? ['Fair', 'prep'] : d === -1 ? ['Tough', 'warn'] : ['Too tough', 'loss'];
            return { label, tone, where, th, taken, odds: '', pct: null, d };
        }
        const [label, tone] = o.p3 >= 0.6 ? ['Easy', 'win'] : o.p3 >= 0.3 ? ['Fair', 'prep'] : o.mu >= 1.8 ? ['Tough', 'warn'] : ['Too tough', 'loss'];
        return { label, tone, where, th, taken, odds: `${Math.round(o.p3 * 100)}% 3★ · ~${o.mu.toFixed(1)}★ avg`, attacks: o.attacks, pct: Math.round(o.p3 * 100), mu: o.mu, d };
    };
    const fitTitle = (f) => f.odds ? `Chances from ${f.attacks ? `${f.attacks} tracked attack${f.attacks === 1 ? '' : 's'} by this member` : 'the clan average (no tracked attacks yet)'} and the Town Hall gap.` : 'Based on the Town Hall gap only.';
    // Plans of ended wars: only the Leader may change them (the Worker enforces it too).
    const ended = () => ['ended', 'unconfirmed'].includes(warPhase(war));
    const role = () => store.session?.role;
    const roleAllows = () => role() === 'leader' || (role() === 'coLeader' && !ended());
    // New sign-ups wait an hour (and a sync) before editing, and only plan wars whose
    // preparation day started after they signed up (the Worker enforces both).
    const lockReason = () => {
        const linked = store.session?.linkedAt;
        if (!Number.isFinite(linked)) return 'Sign out and in again to edit war plans.';
        const start = parseCoc(war.preparationStartTime || war.startTime);
        if (!(start && linked < start.getTime())) return 'This war started before you signed up, so you can see its plan but not change it. You can plan the next war.';
        const from = linked + NEW_LINK_WAIT;
        if (Date.now() < from) return `New sign-ups can edit war plans an hour after signing up, once the clan has synced (from about ${new Date(from).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}). Reload then.`;
        if (!(Date.parse(store.status?.lastSuccess || '') > linked)) return 'New sign-ups can edit war plans once the clan has synced since they signed up. Reload after the next hourly sync.';
        return null;
    };
    const canEdit = () => roleAllows() && !lockReason();
    const savedNote = () => {
        const stored = store.warPlans.plans[war.id];
        if (!stored) return '<p class="note">No plan saved for this war yet: everyone attacks their mirror base and nobody is opted out.</p>';
        if (stored.frozen) return '<p class="note">No plan was saved for this war: everyone attacked their mirror base and nobody was opted out.</p>';
        const when = stored.updatedAt ? `<span title="${esc(fmtDate(new Date(stored.updatedAt)))}">${esc(timeAgo(stored.updatedAt))}</span>` : '';
        return `<p class="note" data-plan-saved>Saved${stored.updatedBy?.name ? ` by <b>${esc(stored.updatedBy.name)}</b>` : ''}${when ? `, ${when}` : ''}.</p>`;
    };

    let draft = effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults);
    // The editor works on "who has which base" and turns it back into a plan on every change.
    let owners = baseOwners(war, draft);
    let dirty = false, open = false;
    let menuFor = null;   // member whose "Add target" menu is open
    // Bulk edits: the selected members, the last checkbox clicked (for Shift-click ranges)
    // and the move controls' values.
    const selected = new Set();
    let lastPicked = null, moveDir = 'up', moveBy = 1;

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
    let message = null;   // the clan-chat message as edited here (null: generated)
    const reset = (plan) => { draft = plan; owners = baseOwners(war, draft); message = null; };


    /** A chosen target in a member's Targets field; editors get an × to remove it. */
    const targetChip = (m, e, editing) => `<span class="tf-chip" title="#${e.mapPosition} ${esc(e.name)} · TH${e.townhallLevel} · ${esc(fit(m, e).label)}">
            <span class="tf-dot ${fit(m, e).tone}" aria-hidden="true"></span>
            <span class="tf-chip-text">#${e.mapPosition} ${esc(e.name)}</span>
            ${editing ? `<button type="button" class="tf-remove" data-remove="${esc(e.tag)}" data-member="${esc(m.tag)}" aria-label="Remove #${e.mapPosition} ${esc(e.name)} from ${esc(m.name)}">×</button>` : ''}
        </span>`;

    const active = () => ours.filter(m => !draft.optedOut.includes(m.tag));
    const nameList = (tags) => tags.map(t => { const m = member.get(t); return `#${m.mapPosition} ${m.name}`; }).join(', ');

    /** Range picker and the actions for the selected members. */
    const bulkBar = () => {
        const n = [...selected].filter(t => !draft.optedOut.includes(t)).length;
        const posOptions = (sel) => ours.map(m => `<option value="${m.mapPosition}" ${m.mapPosition === sel ? 'selected' : ''}>#${m.mapPosition}</option>`).join('');
        const dis = n ? '' : 'disabled';
        return `<div class="plan-bulk" role="group" aria-label="Change several members at once">
            <div class="plan-bulk-row">
                <span class="plan-bulk-count" aria-live="polite">${n ? `<b>${n}</b> selected` : 'Tick members to change them together'}</span>
                <span class="plan-bulk-range">
                    <label><span class="sr-only">Select from position</span><select class="select" data-range="from">${posOptions(ours[0]?.mapPosition)}</select></label>
                    <span class="muted">to</span>
                    <label><span class="sr-only">Select to position</span><select class="select" data-range="to">${posOptions(ours.at(-1)?.mapPosition)}</select></label>
                    <button type="button" class="btn btn-sm" data-plan-act="range" aria-label="Select members in this range">Select</button>
                </span>
            </div>
            <div class="plan-bulk-row">
                <label><span class="sr-only">Direction</span><select class="select" data-move="dir" ${dis}>
                    <option value="up" ${moveDir === 'up' ? 'selected' : ''}>Move up</option>
                    <option value="down" ${moveDir === 'down' ? 'selected' : ''}>Move down</option></select></label>
                <label class="plan-bulk-by"><span>by</span><input class="input input-num" type="number" min="1" max="${war.teamSize - 1}" step="1" data-move="by" value="${moveBy}" ${dis} aria-label="Number of bases"></label>
                <button type="button" class="btn btn-sm" data-plan-act="move" ${dis}>Apply</button>
                <button type="button" class="btn btn-sm" data-plan-act="mirrorSel" ${dis}>Reset to mirror</button>
            </div>
            <div class="plan-bulk-row">
                <button type="button" class="btn btn-sm" data-plan-act="drop" title="Everyone drops one base for each opted-out member below them; members below the last opt-out keep their mirror">Apply opt-out drop</button>
                <span class="note">${draft.optedOut.length ? `${draft.optedOut.length} out: everyone above an opt-out drops one base per opt-out below them.` : 'Tick “Out” for anyone sitting this war out: everyone above them drops a base automatically.'}</span>
            </div>
        </div>`;
    };

    const targetsTable = (editing) => {
        const targets = targetsByAttacker(owners);
        const out = new Set(draft.optedOut);
        const free = theirs.filter(e => !owners.get(e.tag));
        const rows = ours.map(m => {
            const mine = (targets.get(m.tag) || []).map(t => enemy.get(t)).sort((a, b) => a.mapPosition - b.mapPosition);
            const isOut = out.has(m.tag);
            const optCell = editing
                ? `<label class="plan-opt"><input type="checkbox" class="check-input" data-opt="${esc(m.tag)}" ${isOut ? 'checked' : ''} aria-label="${esc(m.name)} opted out"></label>`
                : isOut ? '<span class="badge warn">Opted out</span>' : '<span class="muted">—</span>';
            const canAdd = editing && !isOut && mine.length < MAX_TARGETS && free.length;
            const field = isOut ? '<span class="muted">Sitting out</span>'
                : `<div class="tf${editing ? ' editing' : ''}">
                    ${mine.map(e => targetChip(m, e, editing)).join('')}
                    ${!mine.length && !canAdd ? '<span class="down">No target</span>' : ''}
                    ${canAdd ? `<button type="button" class="tf-add" data-tf-open="${esc(m.tag)}" aria-haspopup="listbox" aria-expanded="${menuFor === m.tag}" aria-label="Add a target for #${m.mapPosition} ${esc(m.name)}">+ Add target</button>` : ''}
                </div>`;
            // One line per target in each detail column, level with its chip.
            const lines = (fn) => `<div class="plan-lines">${mine.map(e => `<div class="plan-line">${fn(e, fit(m, e))}</div>`).join('')}</div>`;
            const thLine = (e, f) => `TH${e.townhallLevel}${f.d ? ` <span class="${f.d < 0 ? 'down' : 'muted'}">(${f.d < 0 ? '+' : '−'}${Math.abs(f.d)})</span>` : ''}`;
            const p3Line = (e, f) => `<span class="plan-p3 ${f.tone}" title="${esc(`${f.label}. ${f.odds || 'No attack history.'}${f.taken ? ` · ${f.taken}` : ''}. ${fitTitle(f)}`)}">${f.pct == null ? '—' : `${f.pct}%`}</span>`;
            const selCell = editing ? `<td class="center"><input type="checkbox" class="check-input" data-sel="${esc(m.tag)}" ${selected.has(m.tag) && !isOut ? 'checked' : ''} ${isOut ? 'disabled' : ''} aria-label="Select #${m.mapPosition} ${esc(m.name)}"></td>` : '';
            return `<tr class="${isOut ? 'plan-out' : ''}${selected.has(m.tag) && !isOut ? ' plan-sel' : ''}">
                ${selCell}
                <td class="num plan-pos">${m.mapPosition}</td>
                <td class="name sticky-col">${esc(m.name)}</td>
                <td class="num plan-th">${m.townhallLevel}</td>
                <td class="center plan-optcell">${optCell}</td>
                <td class="plan-targets">${field}</td>
                <td class="plan-c plan-c-th">${isOut ? '' : lines(thLine)}</td>
                <td class="plan-c plan-c-shift">${isOut ? '' : lines((e, f) => f.where === 'mirror' ? 'Mirror' : esc(f.where))}</td>
                <td class="plan-c plan-c-p3 num">${isOut ? '' : lines(p3Line)}</td>
                <td class="plan-c plan-c-avg num">${isOut ? '' : lines((e, f) => f.mu == null ? '—' : `${f.mu.toFixed(1)}★`)}</td>
                <td class="plan-c plan-c-rate">${isOut ? '' : lines((e, f) => `<span class="badge ${f.tone}">${f.label}</span>${f.taken ? ` <span class="muted">${esc(f.taken)}</span>` : ''}`)}</td>
            </tr>`;
        }).join('');
        return `<div class="table-wrap" data-plan-scroll><table class="table plan-table${editing ? ' editing' : ''}">
                <caption class="sr-only">Our line-up and each member's targets</caption>
                <thead><tr>${editing ? (() => {
                    const n = active().filter(m => selected.has(m.tag)).length, all = active().length;
                    return `<th scope="col" class="center"><input type="checkbox" class="check-input" data-sel-all ${n && n === all ? 'checked' : ''} ${n && n < all ? 'data-mixed' : ''} aria-label="Select everyone who isn't opted out"></th>`;
                })() : ''}<th scope="col" class="num plan-pos">Pos</th><th scope="col" class="sticky-col">Name</th><th scope="col" class="num plan-th">TH</th><th scope="col" class="center">Out</th><th scope="col">Targets</th><th scope="col" class="plan-c-th">Their TH</th><th scope="col" class="plan-c-shift">From mirror</th><th scope="col" class="num plan-c-p3" title="Chance of three stars">3★</th><th scope="col" class="num plan-c-avg" title="Average stars expected for this member on this base">Avg ★</th><th scope="col" class="plan-c-rate">Rating</th></tr></thead>
                <tbody>${rows}</tbody>
            </table></div>
            ${free.length ? `<div class="plan-free">
                <p class="plan-free-title"><span class="badge warn">${free.length}</span> Enemy bases without an attacker</p>
                <div class="table-wrap"><table class="table">
                    <caption class="sr-only">Enemy bases without an attacker</caption>
                    <thead><tr><th scope="col" class="num">Pos</th><th scope="col">Name</th><th scope="col" class="num">TH</th></tr></thead>
                    <tbody>${free.map(e => `<tr><td class="num">${e.mapPosition}</td><td class="name">${esc(e.name)}</td><td class="num">${e.townhallLevel}</td></tr>`).join('')}</tbody>
                </table></div>
            </div>` : ''}`;
    };

    /*
     * The "Add target" menu floats over the page (fixed position), so it isn't
     * cut off by the table's sideways scroll and doesn't push rows down.
     */
    const menu = document.createElement('div');
    menu.className = 'tf-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    card.append(menu);
    const closeMenu = (refocus = true) => {
        if (!menuFor) return;
        const tag = menuFor;
        menuFor = null;
        menu.hidden = true;
        const btn = card.querySelector(`[data-tf-open="${tag}"]`);
        btn?.setAttribute('aria-expanded', 'false');
        if (refocus) btn?.focus();
    };
    /** Under the button, or above it when there isn't room; kept on screen. */
    const place = (btn) => {
        const r = btn.getBoundingClientRect(), w = Math.min(360, innerWidth - 16);
        menu.style.width = `${w}px`;
        menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
        const h = menu.offsetHeight, below = innerHeight - r.bottom - 8;
        menu.style.top = `${below >= Math.min(h, 240) || r.top < below ? r.bottom + 4 : Math.max(8, r.top - h - 4)}px`;
    };
    const openMenu = (btn) => {
        const m = member.get(btn.dataset.tfOpen);
        const free = theirs.filter(e => !owners.get(e.tag));
        menuFor = m.tag;
        btn.setAttribute('aria-expanded', 'true');
        menu.setAttribute('aria-label', `Unassigned bases for #${m.mapPosition} ${m.name}`);
        menu.innerHTML = free.map(e => {
            const f = fit(m, e);
            return `<button type="button" role="option" class="tf-option" data-choose="${esc(e.tag)}" title="${esc(fitTitle(f))}">
                <span class="tf-opt-pos">#${e.mapPosition}</span>
                <span class="tf-opt-main"><span class="tf-opt-name">${esc(e.name)}</span><span class="tf-opt-sub">${esc([`TH${e.townhallLevel}`, f.where, f.odds, f.taken].filter(Boolean).join(' · '))}</span></span>
                <span class="badge ${f.tone}">${f.label}</span>
            </button>`;
        }).join('');
        menu.hidden = false;
        place(btn);
        // Start on the free base closest to the member's own position.
        const near = free.reduce((a, e) => Math.abs(e.mapPosition - m.mapPosition) < Math.abs(a.mapPosition - m.mapPosition) ? e : a, free[0]);
        const opt = near && menu.querySelector(`[data-choose="${near.tag}"]`);
        opt?.focus({ preventScroll: true });
        if (opt) menu.scrollTop = Math.max(0, opt.offsetTop - 4);
    };
    menu.addEventListener('click', (e) => {
        const opt = e.target.closest('[data-choose]');
        if (!opt || !menuFor) return;
        const tag = menuFor;
        closeMenu(false);
        owners.set(opt.dataset.choose, tag);
        commit(`[data-tf-open="${tag}"], [data-member="${tag}"][data-remove]`);
    });
    menu.addEventListener('keydown', (e) => {
        const opts = [...menu.querySelectorAll('.tf-option')];
        const i = opts.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); opts[Math.min(opts.length - 1, i + 1)]?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); opts[Math.max(0, i - 1)]?.focus(); }
        else if (e.key === 'Home') { e.preventDefault(); opts[0]?.focus(); }
        else if (e.key === 'End') { e.preventDefault(); opts.at(-1)?.focus(); }
        else if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') e.preventDefault(); closeMenu(e.key === 'Escape'); }
    });
    // Close when clicking elsewhere. On scroll or resize (phones resize as the
    // address bar moves) the menu follows its button, closing once it's off screen.
    const onDocClick = (e) => { if (menuFor && !menu.contains(e.target) && !e.target.closest('[data-tf-open]')) closeMenu(false); };
    const onMove = (e) => {
        if (!menuFor || (e.target instanceof Node && menu.contains(e.target))) return;
        const btn = card.querySelector(`[data-tf-open="${menuFor}"]`);
        const r = btn?.getBoundingClientRect();
        if (!r || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) closeMenu(false);
        else place(btn);
    };
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('scroll', onMove, true);
    addEventListener('resize', onMove);
    const stopWatching = () => {
        document.removeEventListener('click', onDocClick, true);
        document.removeEventListener('scroll', onMove, true);
        removeEventListener('resize', onMove);
    };

    /** The saved plan as one paragraph for the clan chat, editable before copying. */
    const messageBox = () => {
        const stored = store.warPlans.plans[war.id];
        if (!stored || stored.frozen || ended()) return '';
        if (dirty) return '<p class="note">Save the plan to get a message for the clan chat.</p>';
        const text = message ?? planMessage(war, draft);
        return `<div class="plan-msg">
            <label class="plan-msg-title" for="plan-msg-${esc(war.id)}">Message for the clan chat</label>
            <textarea class="input plan-msg-text" id="plan-msg-${esc(war.id)}" rows="4" data-plan-msg spellcheck="false">${esc(text)}</textarea>
            <div class="row-wrap">
                <button type="button" class="btn btn-primary" data-plan-act="copy">Copy message</button>
                <button type="button" class="btn" data-plan-act="msgReset" ${message == null ? 'hidden' : ''}>Reset text</button>
            </div>
        </div>`;
    };

    /** The message box grows to show the whole paragraph. */
    const fitMessage = () => {
        const box = card.querySelector('[data-plan-msg]');
        if (box) { box.style.height = 'auto'; box.style.height = `${box.scrollHeight + 2}px`; }
    };

    const draw = (focus) => {
        if (!card.isConnected) { stopWatching(); return; }
        closeMenu(false);
        // Re-rendering would jump the table back to its left edge and move the page; keep both.
        const sx = card.querySelector('[data-plan-scroll]')?.scrollLeft || 0;
        const y = scrollY;
        const editing = canEdit();
        $('[data-plan-sub]').textContent = planSummary(war, draft);
        $('[data-plan-body]').innerHTML = `
            ${savedNote()}
            ${messageBox()}
            <details class="disclosure" data-plan-details ${open ? 'open' : ''}>
                <summary>${editing ? 'Edit targets' : 'Targets'}</summary>
                <div class="stack" style="gap:12px">
                    ${editing ? `
                        <p class="note">Everyone starts on their mirror base. Ticking “Out” drops everyone above that member one base (two opt-outs below you: two bases), so members below the last opt-out keep their mirror and the top bases are left for second attacks. Once you have changed targets by hand, “Out” only frees that member's base; press “Apply opt-out drop” to redo the drop. To move several members at once, tick them (or tick the top box for everyone, Shift-click for a range, or pick a range and press “Select”), then move them up or down by any number, or reset them to their mirror base (tick the top box first to reset everyone). Fine-tune anyone with × and “+ Add target” (up to ${MAX_TARGETS} each). Each target and each choice in “+ Add target” shows that member's chance of three stars and a rating (Easy, Fair, Tough or Too tough), from their past war attacks and the Town Hall gap.</p>
                        ${bulkBar()}` : ''}
                    ${targetsTable(editing)}
                    ${editing ? `<div class="row-wrap">
                            <button type="button" class="btn btn-primary" data-plan-act="save">Save plan</button>
                            ${dirty ? '<button type="button" class="btn" data-plan-act="undo">Undo changes</button>' : ''}
                        </div>` : ''}
                </div>
            </details>`;
        $('[data-plan-signin]').textContent = editing ? `Editing as ${store.session.name}.`
            : roleAllows() ? lockReason()
            : role() === 'coLeader' ? 'This war has ended, so only the Leader can change its plan.'
            : 'Only Leaders and Co-Leaders can edit war plans.';
        // Some but not all selected: show the top box as partly ticked.
        const all = card.querySelector('[data-sel-all]');
        if (all) all.indeterminate = all.hasAttribute('data-mixed');
        fitMessage();
        const wrap = card.querySelector('[data-plan-scroll]');
        if (wrap) wrap.scrollLeft = sx;
        if (focus) card.querySelector(focus)?.focus({ preventScroll: true });
        if (scrollY !== y) scrollTo(scrollX, y);
    };

    // All controls are re-rendered on change, so listen once on the card.
    card.addEventListener('toggle', (e) => { if (e.target.matches('[data-plan-details]')) open = e.target.open; }, true);
    card.addEventListener('input', (e) => {
        if (!e.target.matches('[data-plan-msg]')) return;
        message = e.target.value;
        fitMessage();
        const undo = card.querySelector('[data-plan-act="msgReset"]');
        if (undo) undo.hidden = false;
    });
    card.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.opt) {
            const tag = t.dataset.opt;
            const before = draft.optedOut;
            draft.optedOut = t.checked ? [...draft.optedOut, tag] : draft.optedOut.filter(x => x !== tag);
            // Untouched plans follow the clan's opt-out rule: everyone above an opt-out drops one base.
            // Once targets were changed by hand, opting out only frees the member's bases.
            const following = sameOwners(owners, dropForOptOuts(war, before)) || sameOwners(owners, baseOwners(war, { strategy: 'mirror', optedOut: before, assignments: {} }));
            if (following) {
                owners = dropForOptOuts(war, draft.optedOut);
                selected.delete(tag);
                const n = draft.optedOut.length;
                commit(`[data-opt="${tag}"]`);
                setStatus(n ? `${n} opted out: everyone above ${n === 1 ? 'them' : 'an opt-out'} drops one base per opt-out below them. Not saved yet.` : 'Everyone is back on their mirror base. Not saved yet.');
                return;
            } else if (t.checked) {
                for (const [b, a] of owners) if (a === tag) owners.set(b, null);
                selected.delete(tag);
            } else {
                const mirror = theirs.find(x => x.mapPosition === member.get(tag)?.mapPosition);
                if (mirror && !owners.get(mirror.tag)) owners.set(mirror.tag, tag);
            }
            commit(`[data-opt="${tag}"]`);
        } else if (t.dataset.move === 'dir') {
            moveDir = t.value === 'down' ? 'down' : 'up';
        } else if (t.dataset.move === 'by') {
            const v = Number(t.value);
            if (!Number.isInteger(v) || v < 1 || v >= war.teamSize) { setStatus(`Move by a whole number from 1 to ${war.teamSize - 1}.`, 'down'); return; }
            moveBy = v;
        }
    });
    card.addEventListener('click', async (e) => {
        const sel = e.target.closest('[data-sel], [data-sel-all]');
        if (sel) {
            if (sel.matches('[data-sel-all]')) {
                const all = active();
                const every = all.every(m => selected.has(m.tag));
                selected.clear();
                if (!every) for (const m of all) selected.add(m.tag);
                lastPicked = null;
            } else {
                const tag = sel.dataset.sel;
                const on = sel.checked;
                // Shift-click: everything between the last ticked box and this one follows it.
                if (e.shiftKey && lastPicked && lastPicked !== tag) {
                    const [a, b] = [member.get(lastPicked).mapPosition, member.get(tag).mapPosition].sort((x, y) => x - y);
                    for (const m of active()) if (m.mapPosition >= a && m.mapPosition <= b) on ? selected.add(m.tag) : selected.delete(m.tag);
                } else on ? selected.add(tag) : selected.delete(tag);
                lastPicked = tag;
            }
            draw(sel.matches('[data-sel-all]') ? '[data-sel-all]' : `[data-sel="${sel.dataset.sel}"]`);
            return;
        }
        const opener = e.target.closest('[data-tf-open]');
        if (opener) {
            if (menuFor === opener.dataset.tfOpen) closeMenu();
            else { closeMenu(false); openMenu(opener); }
            return;
        }
        const remove = e.target.closest('[data-remove]');
        if (remove) {
            owners.set(remove.dataset.remove, null);
            const tag = remove.dataset.member;
            commit(`[data-tf-open="${tag}"], [data-member="${tag}"][data-remove]`);
            return;
        }
        const btn = e.target.closest('[data-plan-act]');
        if (!btn) return;
        const act = btn.dataset.planAct;
        const bulk = (fn, label) => {
            const { owners: next, missed } = fn();
            owners = next;
            commit(`[data-plan-act="${act}"]`);
            setStatus(missed.length ? `${label}. No free base for ${nameList(missed)}: give them one with “+ Add target”. Not saved yet.` : `${label}. Not saved yet.`, missed.length ? 'down' : '');
        };
        if (act === 'copy') {
            const box = card.querySelector('[data-plan-msg]');
            const text = box.value;
            try {
                await navigator.clipboard.writeText(text);
            } catch {
                // Older browsers or no clipboard permission: copy the selected text instead.
                box.select();
                if (!document.execCommand?.('copy')) { setStatus('Couldn\'t copy automatically. The message is selected: copy it from there.', 'down'); return; }
            }
            setStatus('Message copied. Paste it into the clan chat.', 'up');
            return;
        }
        if (act === 'msgReset') {
            message = null;
            draw('[data-plan-act="copy"]');
            return;
        }
        if (act === 'range') {
            const [a, b] = ['from', 'to'].map(k => Number(card.querySelector(`[data-range="${k}"]`).value)).sort((x, y) => x - y);
            for (const m of active()) if (m.mapPosition >= a && m.mapPosition <= b) selected.add(m.tag);
            draw('[data-plan-act="range"]');
        } else if (act === 'move') {
            const by = Number(card.querySelector('[data-move="by"]').value);
            if (!Number.isInteger(by) || by < 1 || by >= war.teamSize) { setStatus(`Move by a whole number from 1 to ${war.teamSize - 1}.`, 'down'); return; }
            moveBy = by;
            moveDir = card.querySelector('[data-move="dir"]').value === 'down' ? 'down' : 'up';
            bulk(() => moveSelected(war, owners, selected, draft.optedOut, moveDir === 'up' ? by : -by),
                `Moved ${selected.size} ${selected.size === 1 ? 'member' : 'members'} ${moveDir} ${by}`);
        } else if (act === 'drop') {
            owners = dropForOptOuts(war, draft.optedOut);
            commit('[data-plan-act="drop"]');
            setStatus(`Targets reset by the opt-out rule (${draft.optedOut.length} out). Not saved yet.`);
        } else if (act === 'mirrorSel') {
            bulk(() => mirrorSelected(war, owners, selected, draft.optedOut), 'Selected members are back on their mirror base');
        } else if (act === 'undo') {
            reset(effectivePlan(store.warPlans.plans[war.id], store.warPlans.defaults));
            dirty = false;
            setStatus('Changes undone.');
            draw('[data-plan-act="save"]');
        } else if (act === 'save') {
            btn.disabled = true;
            setStatus('Saving…');
            try {
                const { strategy, optedOut, assignments } = draft;
                const saved = await saveWarPlan(war.id, { strategy, optedOut, assignments, rules: draft.rules });
                reset(effectivePlan(saved, store.warPlans.defaults));
                dirty = false;
                setStatus('Plan saved for the whole clan. Copy the message above for the clan chat.', 'up');
                draw(`[data-plan-act="${act}"]`);
                card.querySelector('.plan-msg')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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
