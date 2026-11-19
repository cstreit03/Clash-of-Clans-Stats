/**
 * Blacklist: players removed for breaking clan rules. Leaders and Co-Leaders
 * add a tag with a reason; if that player is ever back in the clan, an alert
 * shows on their bell (header) until someone marks it handled. Route #/blacklist.
 */
import { store, canManageBlacklist, loadBlacklist, saveBlacklistEntry, removeBlacklistEntry, markAlertHandled, members } from '../store.js';
import { esc, icons, timeAgo, fmtDate } from '../util.js';

const when = (ms) => ms ? `<span title="${esc(fmtDate(new Date(ms)))} ${esc(new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))}">${esc(timeAgo(new Date(ms).toISOString()))}</span>` : '';
const who = (b) => b?.name ? esc(b.name) : 'someone';

/** One alert line, shared with the header bell. */
export function alertHtml(a, { compact = false } = {}) {
    const status = a.leftAt ? `left ${when(a.leftAt)}` : '<b class="down">still in the clan</b>';
    return `<div class="bl-alert${a.handledAt ? ' handled' : ''}">
        <span class="bl-alert-icon" aria-hidden="true">${icons.ban}</span>
        <div class="min-w-0">
            <p class="bl-alert-title"><b>${esc(a.name || a.tag)}</b> <span class="muted">${esc(a.tag)}</span> joined ${when(a.seenAt)} · ${status}</p>
            ${a.reason ? `<p class="bl-alert-reason">${compact ? '' : 'Blacklisted: '}${esc(a.reason)}</p>` : a.onList ? '' : '<p class="bl-alert-reason muted">No longer on the blacklist.</p>'}
            ${a.handledAt ? `<p class="bl-alert-reason muted">Handled by ${who(a.handledBy)} ${when(a.handledAt)}</p>` : ''}
        </div>
        ${a.handledAt ? '' : `<button type="button" class="btn btn-sm" data-handle="${a.id}">Mark handled</button>`}
    </div>`;
}

export function render(root) {
    root.innerHTML = `<div class="page-head"><div><h1 class="page-title" tabindex="-1">Blacklist</h1>
        <p class="page-sub">Players removed for breaking clan rules. If one joins again, Leaders and Co-Leaders get an alert on the bell.</p></div></div>
        <div class="stack" id="blBody"></div>`;
    const body = root.querySelector('#blBody');
    if (!store.session) { body.innerHTML = '<p class="note"><a href="#/account">Sign in</a> as a Leader or Co-Leader to see the blacklist.</p>'; return; }
    if (!canManageBlacklist()) { body.innerHTML = '<p class="note">Only Leaders and Co-Leaders can see the blacklist.</p>'; return; }

    let editing = null;     // tag being edited
    let status = { text: '', tone: '' };
    const setStatus = (text, tone = '') => { status = { text, tone }; const el = body.querySelector('[data-bl-status]'); if (el) { el.textContent = text; el.className = `note plan-status ${tone}`; } };

    let keepForm = true;    // redraws (e.g. the bell's refresh) keep what's typed in the form
    const draw = (focus) => {
        const form = body.querySelector('[data-bl-form]');
        const typed = keepForm && form ? { tag: form.tag.value, name: form.name.value, reason: form.reason.value } : null;
        keepForm = true;
        const bl = store.blacklist;
        if (!bl) { body.innerHTML = '<p class="note">Loading the blacklist…</p>'; return; }
        const current = new Map(members().map(m => [m.tag, m]));
        const open = bl.alerts.filter(a => !a.handledAt), past = bl.alerts.filter(a => a.handledAt);
        const entry = editing ? bl.entries.find(e => e.tag === editing) : null;
        body.innerHTML = `
            ${open.length ? `<section class="card bl-open" aria-labelledby="bl-alerts-h"><div class="card-head"><div><h2 class="card-title" id="bl-alerts-h">${open.length} open alert${open.length === 1 ? '' : 's'}</h2>
                <p class="card-sub">Blacklisted players seen in the clan. Mark an alert handled once someone has dealt with it; it clears for everyone.</p></div></div>
                <div class="stack" style="gap:8px">${open.map(a => alertHtml(a)).join('')}</div></section>` : ''}
            <section class="card" aria-labelledby="bl-form-h">
                <div class="card-head"><div><h2 class="card-title" id="bl-form-h">${entry ? `Edit ${esc(entry.name || entry.tag)}` : 'Add a player'}</h2>
                <p class="card-sub">The tag is on their profile in game (it starts with #). The name is looked up from the tag if you leave it empty.</p></div></div>
                <form class="bl-form" data-bl-form novalidate>
                    <label class="field"><span>Player tag</span><input class="input" name="tag" required autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="#28YQ9LPJ" value="${esc(entry?.tag || '')}" ${entry ? 'readonly' : ''} list="bl-members"></label>
                    <label class="field"><span>Name <span class="muted">(optional)</span></span><input class="input" name="name" maxlength="40" autocomplete="off" value="${esc(entry?.name || '')}"></label>
                    <label class="field bl-reason"><span>Reason</span><textarea class="input" name="reason" required maxlength="500" rows="2" placeholder="e.g. Repeatedly ignored war plan, attacked other members' bases">${esc(entry?.reason || '')}</textarea></label>
                    <div class="row-wrap"><button type="submit" class="btn btn-primary">${entry ? 'Save changes' : 'Add to blacklist'}</button>
                        ${entry ? '<button type="button" class="btn" data-bl-cancel>Cancel</button>' : ''}</div>
                    <datalist id="bl-members">${[...current.values()].map(m => `<option value="${esc(m.tag)}">${esc(m.name)}</option>`).join('')}</datalist>
                </form>
                <p class="note plan-status ${status.tone}" role="status" aria-live="polite" data-bl-status>${esc(status.text)}</p>
            </section>
            <section class="card" aria-labelledby="bl-list-h">
                <div class="card-head"><div><h2 class="card-title" id="bl-list-h">Blacklisted players</h2><p class="card-sub">${bl.entries.length} player${bl.entries.length === 1 ? '' : 's'}</p></div></div>
                ${bl.entries.length ? `<div class="table-wrap"><table class="table">
                    <caption class="sr-only">Blacklisted players</caption>
                    <thead><tr><th scope="col" class="sticky-col">Player</th><th scope="col">Reason</th><th scope="col">Added</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
                    <tbody>${bl.entries.map(e => `<tr>
                        <td class="name sticky-col">${esc(e.name || '—')}<div class="muted" style="font-weight:400;font-size:12px">${esc(e.tag)}</div></td>
                        <td class="wrap"><div class="bl-reason-cell">${esc(e.reason)}</div></td>
                        <td>${when(e.addedAt)}<div class="muted" style="font-size:12px">by ${who(e.addedBy)}${e.updatedAt !== e.addedAt ? `, edited by ${who(e.updatedBy)}` : ''}</div></td>
                        <td>${e.inClan ? '<span class="badge loss">In the clan</span>' : '<span class="muted">Not in the clan</span>'}</td>
                        <td><div class="row-wrap" style="flex-wrap:nowrap"><button type="button" class="btn btn-sm" data-edit="${esc(e.tag)}">Edit</button>
                            <button type="button" class="btn btn-sm" data-remove="${esc(e.tag)}" aria-label="Remove ${esc(e.name || e.tag)} from the blacklist">Remove</button></div></td>
                    </tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nobody is blacklisted.</p>'}
            </section>
            ${past.length ? `<section class="card" aria-labelledby="bl-past-h"><div class="card-head"><div><h2 class="card-title" id="bl-past-h">Handled alerts</h2><p class="card-sub">The latest ${past.length}</p></div></div>
                <div class="stack" style="gap:8px">${past.map(a => alertHtml(a)).join('')}</div></section>` : ''}`;
        const f = body.querySelector('[data-bl-form]');
        if (typed && f) for (const k of ['tag', 'name', 'reason']) if (!(k === 'tag' && editing)) f[k].value = typed[k];
        if (focus) body.querySelector(focus)?.focus();
    };
    const fresh = (focus) => { keepForm = false; draw(focus); };

    const run = async (fn, done) => {
        try { await fn(); setStatus(done, 'up'); }
        catch (e) { setStatus(e.status === 401 ? 'You are signed out. Sign in again and retry.' : e.message, 'down'); return false; }
        return true;
    };

    body.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = e.target;
        const tag = f.tag.value.trim(), reason = f.reason.value.trim(), name = f.name.value.trim();
        if (!tag) { setStatus('Enter the player\'s tag.', 'down'); f.tag.focus(); return; }
        if (!reason) { setStatus('Give a reason, so other leaders know why.', 'down'); f.reason.focus(); return; }
        f.querySelector('[type=submit]').disabled = true;
        const wasEditing = editing;
        const ok = await run(() => saveBlacklistEntry(tag, reason, name), wasEditing ? 'Saved.' : `Added ${name || tag.toUpperCase()} to the blacklist.`);
        if (ok) { editing = null; fresh('[name=tag]'); }
        else f.querySelector('[type=submit]').disabled = false;
    });
    body.addEventListener('click', async (e) => {
        const t = e.target.closest('[data-edit], [data-remove], [data-handle], [data-bl-cancel]');
        if (!t) return;
        if (t.dataset.edit) { editing = t.dataset.edit; setStatus(''); fresh('[name=reason]'); body.querySelector('[data-bl-form]')?.scrollIntoView({ block: 'nearest' }); return; }
        if (t.matches('[data-bl-cancel]')) { editing = null; fresh('[name=tag]'); return; }
        if (t.dataset.remove) {
            const e2 = store.blacklist.entries.find(x => x.tag === t.dataset.remove);
            if (!confirm(`Remove ${e2?.name || t.dataset.remove} from the blacklist? They won't trigger alerts any more.`)) return;
            t.disabled = true;
            if (await run(() => removeBlacklistEntry(t.dataset.remove), 'Removed from the blacklist.')) { if (editing === t.dataset.remove) { editing = null; fresh(); } else draw(); }
            else t.disabled = false;
            return;
        }
        if (t.dataset.handle) {
            t.disabled = true;
            if (await run(() => markAlertHandled(t.dataset.handle), 'Alert marked handled.')) draw();
            else t.disabled = false;
        }
    });
    const onChange = () => { if (body.isConnected) draw(); };
    window.addEventListener('blacklist-change', onChange);
    draw();
    loadBlacklist();
    return () => window.removeEventListener('blacklist-change', onChange);
}
