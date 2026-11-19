/**
 * Blacklist: players removed for breaking clan rules. Leaders and Co-Leaders
 * add a tag with a reason; if that player is ever back in the clan, an alert
 * shows on their bell (header) until someone marks it handled. Route #/blacklist.
 */
import { store, canManageBlacklist, loadBlacklist, saveBlacklistEntry, removeBlacklistEntry, markAlertHandled, members, lookupPlayer } from '../store.js';
import { esc, icons, timeAgo, fmtDate } from '../util.js';

/**
 * What's typed or pasted into the tag box (which shows the # itself): drops any
 * #, spaces and other characters, upper-cases, and turns the letter O into a zero
 * (tags never contain O). "#2pulpgl9o" -> "2PULPGL90".
 */
export const cleanTag = (s) => String(s || '').toUpperCase().replace(/O/g, '0').replace(/[^0-9A-Z]/g, '');
/** A complete-looking tag (tags use only these characters; most are 8-9 long). */
const TAG_RE = /^[0289PYLQGRJCUV]{3,12}$/;

/**
 * The tag in whatever was pasted: a bare tag ("#2PULPGL90"), the game's share
 * link (".../en?action=OpenPlayerProfile&tag=2PULPGL90") or a line of text with
 * a tag in it. Falls back to cleaning the whole text.
 */
export function tagFromText(text) {
    const t = String(text || '').trim();
    const param = /[?&]tag=([^&#\s]+)/i.exec(t);
    if (param) { try { return cleanTag(decodeURIComponent(param[1])); } catch { return cleanTag(param[1]); } }
    const hashed = /#\s?([0289PYLQGRJCUVO]{3,12})\b/i.exec(t);
    if (hashed) return cleanTag(hashed[1]);
    const words = t.split(/\s+/).map(cleanTag).filter(w => TAG_RE.test(w) && w.length >= 6);
    return words.length === 1 ? words[0] : cleanTag(t);
}
/** Browsers that let a button read the clipboard (it asks permission or shows a Paste bubble). */
const canReadClipboard = () => typeof navigator !== 'undefined' && !!navigator.clipboard?.readText && window.isSecureContext;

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
    /*
     * Who the typed tag belongs to: { tag, state, player?, entry?, message? } with
     * state 'loading' | 'found' (a real player, can be added) | 'listed' (already on
     * the blacklist) | 'missing' (no such player) | 'error'. Only 'found' enables
     * "Add to blacklist": every entry is a player the search has confirmed.
     */
    let lookup = null, lookupRun = 0;
    // Answers kept for this visit, so a tag is never looked up twice.
    const answers = new Map();
    const formTag = () => cleanTag(body.querySelector('[data-bl-form] [name=tag]')?.value);
    const listedEntry = (tag) => store.blacklist?.entries.find(e => e.tag === `#${tag}`);
    const canAdd = () => !editing && lookup?.state === 'found' && lookup.tag === formTag();
    const lookupHtml = () => {
        if (!lookup) return '';
        if (lookup.state === 'loading') return 'Looking up the tag…';
        if (lookup.state === 'found') {
            const p = lookup.player;
            const where = p.source === 'roster' ? 'in your clan\'s roster' : p.clan ? `in ${esc(p.clan.name)}` : 'not in a clan';
            return `${icons.user}<span><b>${esc(p.name || 'Unnamed')}</b>${p.townHall ? ` · TH${p.townHall}` : ''} · ${where}</span>`;
        }
        if (lookup.state === 'listed') {
            const e = lookup.entry;
            return `<span class="down"><b>${esc(e.name || `#${lookup.tag}`)}</b> is already on the blacklist${e.addedBy?.name ? ` (added by ${esc(e.addedBy.name)} ${when(e.addedAt)})` : ''}.</span>
                <button type="button" class="btn btn-sm" data-edit="#${esc(lookup.tag)}">Edit their entry</button>`;
        }
        return `<span class="${lookup.state === 'missing' ? 'down' : 'muted'}">${esc(lookup.message)}</span>`;
    };
    /** Shows the lookup result and enables "Add" only for a found player. */
    const showLookup = () => {
        const el = body.querySelector('[data-bl-lookup]');
        if (el) { el.innerHTML = lookupHtml(); el.hidden = !lookup; }
        const add = body.querySelector('[data-bl-form] [type=submit]');
        if (add && !editing) add.disabled = !canAdd();
        const hint = body.querySelector('[data-bl-add-hint]');
        if (hint) hint.hidden = !!editing || canAdd() || lookup?.state === 'listed';
    };
    /**
     * Who a tag belongs to. Players already on the blacklist and clan members are
     * answered from what the page has; anyone else is one lookup, made only when
     * asked (search button, Enter, or pasting a whole tag) and remembered.
     */
    const runLookup = async (raw) => {
        const tag = cleanTag(raw);
        if (!tag) { lookup = null; showLookup(); return; }
        if (!TAG_RE.test(tag)) { lookup = { tag, state: 'missing', message: `#${tag} isn't a valid tag: tags only use 0 2 8 9 P Y L Q G R J C U V.` }; showLookup(); return; }
        const listed = listedEntry(tag);
        if (listed) { lookup = { tag, state: 'listed', entry: listed }; showLookup(); return; }
        const local = members().find(m => m.tag === `#${tag}`);
        if (local && !answers.has(tag)) answers.set(tag, { tag, state: 'found', player: { name: local.name, townHall: local.townHallLevel, source: 'roster' } });
        if (answers.has(tag)) { lookup = answers.get(tag); showLookup(); return; }
        lookup = { tag, state: 'loading' };
        showLookup();
        const run = ++lookupRun;
        try {
            const player = await lookupPlayer(`#${tag}`);
            answers.set(tag, player.listed ? { tag, state: 'listed', entry: player.listed } : { tag, state: 'found', player });
        } catch (e) {
            if (e.status === 404) answers.set(tag, { tag, state: 'missing', message: e.message });
            else if (run === lookupRun) { lookup = { tag, state: 'error', message: e.message }; showLookup(); }
            if (!answers.has(tag)) return;
        }
        if (run !== lookupRun || formTag() !== tag) return;
        lookup = answers.get(tag);
        showLookup();
    };
    const draw = (focus) => {
        const form = body.querySelector('[data-bl-form]');
        const typed = keepForm && form ? { tag: form.tag.value, reason: form.reason.value } : null;
        keepForm = true;
        const bl = store.blacklist;
        if (!bl) { body.innerHTML = '<p class="note">Loading the blacklist…</p>'; return; }
        const open = bl.alerts.filter(a => !a.handledAt), past = bl.alerts.filter(a => a.handledAt);
        const entry = editing ? bl.entries.find(e => e.tag === editing) : null;
        body.innerHTML = `
            ${open.length ? `<section class="card bl-open" aria-labelledby="bl-alerts-h"><div class="card-head"><div><h2 class="card-title" id="bl-alerts-h">${open.length} open alert${open.length === 1 ? '' : 's'}</h2>
                <p class="card-sub">Blacklisted players seen in the clan. Mark an alert handled once someone has dealt with it; it clears for everyone.</p></div></div>
                <div class="stack" style="gap:8px">${open.map(a => alertHtml(a)).join('')}</div></section>` : ''}
            <section class="card" aria-labelledby="bl-form-h">
                <div class="card-head"><div><h2 class="card-title" id="bl-form-h">${entry ? `Edit ${esc(entry.name || entry.tag)}` : 'Add a player'}</h2>
                <p class="card-sub">${entry ? `${esc(entry.tag)} · added by ${who(entry.addedBy)} ${when(entry.addedAt)}. You can change the reason.` : 'The tag is on their profile in game. Paste it with or without the #, then search: only a player the search finds can be added.'}</p></div></div>
                <form class="bl-form" data-bl-form novalidate>
                    <div class="field"><label for="bl-tag">Player tag</label>
                        <div class="tag-input${entry ? ' readonly' : ''}"><span class="tag-prefix" aria-hidden="true">#</span><input class="input" id="bl-tag" name="tag" required autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" enterkeyhint="search" maxlength="20" placeholder="28YQ9LPJ" value="${esc(cleanTag(entry?.tag))}" ${entry ? 'readonly' : ''} aria-describedby="bl-lookup">
                            ${entry ? '' : `${canReadClipboard() ? `<button type="button" class="tag-paste" data-bl-paste aria-label="Paste a tag and look it up" title="Paste a tag and look it up">${icons.paste}<span>Paste</span></button>` : ''}<button type="button" class="tag-search" data-bl-search aria-label="Look up this tag" title="Look up this tag">${icons.search}</button>`}</div>
                        <p class="bl-lookup" id="bl-lookup" data-bl-lookup aria-live="polite" ${lookup ? '' : 'hidden'}>${lookupHtml()}</p></div>
                    <label class="field bl-reason"><span>Reason</span><textarea class="input" name="reason" required maxlength="500" rows="2" placeholder="e.g. Repeatedly ignored war plan, attacked other members' bases">${esc(entry?.reason || '')}</textarea></label>
                    <div class="row-wrap"><button type="submit" class="btn btn-primary" ${entry || canAdd() ? '' : 'disabled'}>${entry ? 'Save changes' : 'Add to blacklist'}</button>
                        ${entry ? '<button type="button" class="btn" data-bl-cancel>Cancel</button>' : `<span class="note" data-bl-add-hint ${canAdd() || lookup?.state === 'listed' ? 'hidden' : ''}>Search the tag first.</span>`}</div>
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
        if (typed && f) for (const k of ['tag', 'reason']) if (!(k === 'tag' && editing)) f[k].value = typed[k];
        showLookup();
        if (focus) body.querySelector(focus)?.focus();
    };
    const fresh = (focus) => { keepForm = false; draw(focus); };

    const run = async (fn, done) => {
        try { await fn(); setStatus(done, 'up'); }
        catch (e) { setStatus(e.status === 401 ? 'You are signed out. Sign in again and retry.' : e.message, 'down'); return false; }
        return true;
    };

    // The tag box shows the # itself: typing or pasting cleans what's in it (a pasted
    // "#abc 123" becomes "ABC123"), keeping the caret where it was.
    body.addEventListener('input', (e) => {
        const t = e.target;
        if (t.name !== 'tag' || t.readOnly) return;
        const clean = cleanTag(t.value);
        if (clean !== t.value) {
            const before = cleanTag(t.value.slice(0, t.selectionStart ?? t.value.length)).length;
            t.value = clean;
            t.setSelectionRange(before, before);
        }
        // A new tag clears the last answer (unless this tag was looked up already);
        // pasting a whole tag looks it up right away.
        if (lookup?.tag !== clean) {
            lookupRun++;
            lookup = listedEntry(clean) ? null : answers.get(clean) || null;
            showLookup();
        }
        if (e.inputType === 'insertFromPaste') runLookup(clean);
    });
    /** Puts a pasted tag in the box and looks it up. */
    const pasteTag = (text) => {
        const box = body.querySelector('[data-bl-form] [name=tag]');
        if (!box || box.readOnly) return;
        const tag = tagFromText(text);
        box.value = tag;
        if (lookup?.tag !== tag) { lookupRun++; lookup = null; showLookup(); }
        if (tag) runLookup(tag);
        else setStatus('That didn\'t look like a player tag.', 'down');
    };
    // Pasting into the box: take the tag out of whatever was copied (a share link, a message).
    body.addEventListener('paste', (e) => {
        if (e.target.name !== 'tag' || e.target.readOnly) return;
        const text = e.clipboardData?.getData('text');
        if (text == null) return;
        e.preventDefault();
        pasteTag(text);
    });
    body.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.name === 'tag' && !e.target.readOnly) { e.preventDefault(); runLookup(e.target.value); }
    });
    body.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = e.target;
        const tag = cleanTag(f.tag.value), reason = f.reason.value.trim();
        const wasEditing = editing;
        if (!wasEditing && !canAdd()) { setStatus(lookup?.state === 'listed' ? 'They\'re already on the blacklist: edit their entry instead.' : 'Search the tag first: only a player the search finds can be added.', 'down'); f.tag.focus(); return; }
        if (!reason) { setStatus('Give a reason, so other leaders know why.', 'down'); f.reason.focus(); return; }
        f.querySelector('[type=submit]').disabled = true;
        const name = wasEditing ? listedEntry(cleanTag(wasEditing))?.name : lookup.player.name;
        const ok = await run(() => saveBlacklistEntry(wasEditing || `#${tag}`, reason, wasEditing ? 'edit' : 'add'),
            wasEditing ? 'Saved.' : `Added ${name || `#${tag}`} to the blacklist.`);
        // No focus back on the tag box afterwards (on phones that pops the keyboard up).
        if (ok) { editing = null; lookup = null; fresh(); }
        else { f.querySelector('[type=submit]').disabled = false; if (!wasEditing) { answers.delete(tag); } }
    });
    body.addEventListener('click', async (e) => {
        if (e.target.closest('[data-bl-search]')) { runLookup(body.querySelector('[data-bl-form] [name=tag]').value); return; }
        if (e.target.closest('[data-bl-paste]')) {
            try { pasteTag(await navigator.clipboard.readText()); }
            catch {
                // Permission refused or nothing readable: fall back to the keyboard / long-press paste.
                body.querySelector('[data-bl-form] [name=tag]')?.focus();
                setStatus('Your browser didn\'t allow reading the clipboard. Press and hold the tag box (or Ctrl+V) to paste.', 'down');
            }
            return;
        }
        const t = e.target.closest('[data-edit], [data-remove], [data-handle], [data-bl-cancel]');
        if (!t) return;
        if (t.dataset.edit) { editing = t.dataset.edit; lookup = null; setStatus(''); fresh('[name=reason]'); body.querySelector('[data-bl-form]')?.scrollIntoView({ block: 'nearest' }); return; }
        if (t.matches('[data-bl-cancel]')) { editing = null; lookup = null; fresh(); return; }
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
