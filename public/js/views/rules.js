/**
 * Clan rules: the clan's promotion / demotion / kick rules, who needs action on
 * them right now, Discord reminders for attacks left, and how CWL bonus medals
 * are ranked. Any signed-in member can read the rules; Leaders and Co-Leaders
 * change them, mark items done and set up the Discord webhook.
 */
import { store, canEditRules, loadRules, saveRules, saveWebhook, testWebhook, setRuleAction } from '../store.js';
import { esc, roleNames, thImg, timeAgo } from '../util.js';
import { METRICS, ACTIONS, RULE_ROLES, REMINDER_HOURS, hoursLabel, ruleSentence, needsAction, newRuleId } from '../rules.js';

const ACTION_TONE = { promote: 'win', demote: 'warn', kick: 'loss', warn: 'draw' };
const clone = (x) => JSON.parse(JSON.stringify(x));
const GROUP_SHOWN = 5;
const ago = (ms) => timeAgo(new Date(ms).toISOString());

export function render(root) {
    root.innerHTML = `<div class="page-head"><div><h1 class="page-title" tabindex="-1">Clan rules</h1></div></div>
        <div class="stack" id="ruBody"><p class="note">Loading the clan's rules…</p></div>`;
    const body = root.querySelector('#ruBody');
    if (!store.session) { body.innerHTML = '<p class="note"><a href="#/account">Sign in</a> as a clan member to see the clan\'s rules.</p>'; return; }
    if (store.session.roleUnconfirmed) { body.innerHTML = '<p class="note">Can\'t confirm your clan role with Clash of Clans right now. Try again in a minute.</p>'; return; }
    if (!store.session.role) { body.innerHTML = '<p class="note">Only clan members can see the clan\'s rules.</p>'; return; }

    let alive = true;
    (store.rules ? Promise.resolve(store.rules) : loadRules())
        .then(() => { if (alive) mount(body); })
        .catch(e => { if (alive) body.innerHTML = `<p class="note down">${esc(e.message)}</p>`; });
    return () => { alive = false; };
}

function mount(body) {
    const editor = canEditRules();
    let draft = clone(store.rules.config);
    let dirty = false;
    let showHandled = false;
    const expanded = new Set();     // rule ids whose whole list is shown

    const setStatus = (sel, text, tone = '') => { const el = body.querySelector(sel); if (el) { el.textContent = text; el.className = `note plan-status ${tone}`; } };
    const markDirty = () => {
        dirty = true;
        body.querySelector('[data-ru-save]')?.removeAttribute('disabled');
        body.querySelector('[data-ru-undo]')?.removeAttribute('hidden');
        setStatus('[data-ru-status]', 'Unsaved changes.');
    };

    /* ---------- Needs action ---------- */
    const actionsHtml = () => {
        const items = needsAction(store.rules.config.rules);
        const decided = store.rules.actions || {};
        const open = items.filter(i => !decided[i.key]);
        const handled = items.filter(i => decided[i.key]);
        const row = (i) => {
            const d = decided[i.key];
            return `<li class="ru-item${d ? ' handled' : ''}">
                <span class="badge ${ACTION_TONE[i.rule.action]}">${ACTIONS[i.rule.action]}</span>
                <img class="th-sm" src="${thImg(i.member.townHallLevel)}" alt="TH${i.member.townHallLevel}">
                <div class="li-main"><p class="li-title"><a href="#/members/${encodeURIComponent(i.member.tag)}">${esc(i.member.name)}</a> <span class="muted">· ${roleNames[i.member.role]}</span></p>
                    <p class="li-sub">${esc(i.reason)}${i.rule.note ? ` · ${esc(i.rule.note)}` : ''}${d ? ` · ${d.status === 'done' ? 'Done' : 'Skipped'} by ${esc(d.by?.name || 'a leader')} ${ago(d.at)}` : ''}</p></div>
                ${editor ? (d ? `<button type="button" class="btn btn-sm" data-act-key="${esc(i.key)}" data-act="">Undo</button>`
                    : `<span class="row" style="gap:6px"><button type="button" class="btn btn-sm" data-act-key="${esc(i.key)}" data-act="done">Done</button>
                        <button type="button" class="btn btn-sm btn-ghost" data-act-key="${esc(i.key)}" data-act="skip">Skip</button></span>`) : ''}
            </li>`;
        };
        return `<section class="card" aria-labelledby="ru-na-h">
            <div class="card-head"><div><h2 class="card-title" id="ru-na-h">Needs action${open.length ? ` <span class="badge warn">${open.length}</span>` : ''}</h2>
                <p class="card-sub">Members the rules below flag right now. Make the change in the game, then mark it done.</p></div></div>
            ${open.length ? store.rules.config.rules.map(rule => {
                const mine = open.filter(i => i.rule.id === rule.id);
                if (!mine.length) return '';
                const all = expanded.has(rule.id);
                return `<div class="ru-group"><p class="ru-group-head"><span>${esc(ruleSentence(rule))}</span><span class="muted">${mine.length}</span></p>
                    <ul class="ru-list">${(all ? mine : mine.slice(0, GROUP_SHOWN)).map(row).join('')}</ul>
                    ${mine.length > GROUP_SHOWN ? `<button type="button" class="btn btn-sm btn-ghost" data-ru-more="${esc(rule.id)}">${all ? 'Show fewer' : `Show all ${mine.length}`}</button>` : ''}</div>`;
            }).join('') : '<p class="note">Nothing needs action. Everyone is within the rules.</p>'}
            ${handled.length ? `<button type="button" class="btn btn-sm btn-ghost" data-ru-handled style="margin-top:12px">${showHandled ? 'Hide' : 'Show'} handled (${handled.length})</button>
                ${showHandled ? `<ul class="ru-list" style="margin-top:8px">${handled.map(row).join('')}</ul>` : ''}` : ''}
            <p class="note" data-ru-act-status></p>
        </section>`;
    };

    /* ---------- Rules ---------- */
    const ruleRow = (r, i) => {
        if (!editor) return `<li class="ru-rule${r.enabled ? '' : ' off'}"><span class="badge ${ACTION_TONE[r.action]}">${ACTIONS[r.action]}</span>
            <div class="li-main"><p class="li-title">${esc(ruleSentence(r))}</p>${r.note ? `<p class="li-sub">${esc(r.note)}</p>` : ''}</div>${r.enabled ? '' : '<span class="badge">Off</span>'}</li>`;
        const opt = (obj, cur) => Object.entries(obj).map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(typeof l === 'string' ? l : l.label)}</option>`).join('');
        return `<li class="ru-rule ru-edit${r.enabled ? '' : ' off'}" data-rule="${i}">
            <label class="ru-switch" title="${r.enabled ? 'On' : 'Off'}"><input type="checkbox" class="check-input" data-f="enabled" ${r.enabled ? 'checked' : ''} aria-label="Rule ${i + 1} on"></label>
            <div class="ru-fields">
                <div class="ru-line">
                    <label><span class="sr-only">Action</span><select class="select" data-f="action">${opt(ACTIONS, r.action)}</select></label>
                    <div class="chips" role="group" aria-label="Applies to">${RULE_ROLES.map(x => `<button type="button" class="chip" data-role="${x}" aria-pressed="${r.appliesTo.includes(x)}">${roleNames[x]}s</button>`).join('')}</div>
                </div>
                <div class="ru-line">
                    <span class="muted">when</span>
                    <label><span class="sr-only">Condition</span><select class="select" data-f="metric">${opt(METRICS, r.metric)}</select></label>
                    <label><span class="sr-only">Number</span><input class="input input-num ru-num" type="number" min="0" step="1" data-f="value" value="${r.value}"></label>
                    <span class="muted">${METRICS[r.metric]?.unit || ''}</span>
                </div>
                <div class="ru-line">
                    <label style="flex:1"><span class="sr-only">Note</span><input class="input" data-f="note" maxlength="120" placeholder="Note (optional), e.g. Member to Elder" value="${esc(r.note || '')}"></label>
                    <button type="button" class="btn btn-sm btn-ghost" data-del="${i}" aria-label="Delete rule ${i + 1}">Delete</button>
                </div>
                <p class="note">${esc(METRICS[r.metric]?.hint || '')}</p>
            </div>
        </li>`;
    };
    const rulesHtml = () => `<section class="card" aria-labelledby="ru-r-h">
        <div class="card-head"><div><h2 class="card-title" id="ru-r-h">Membership rules</h2>
            <p class="card-sub">${editor ? 'Every clan sets its own. Rules only flag members here; nothing changes in the game by itself.' : 'Set by the Leader and Co-Leaders.'}</p></div>
            ${editor ? '<button type="button" class="btn btn-sm" data-ru-add>Add rule</button>' : ''}</div>
        ${draft.rules.length ? `<ul class="ru-rules">${draft.rules.map(ruleRow).join('')}</ul>` : '<p class="note">No rules yet.</p>'}
    </section>`;

    /* ---------- Reminders ---------- */
    const remindersHtml = () => {
        const r = draft.reminders;
        const hook = store.rules.webhook;
        if (!editor) return `<section class="card" id="reminders" aria-labelledby="ru-rem-h"><div class="card-head"><h2 class="card-title" id="ru-rem-h">War reminders</h2></div>
            <p class="note">${r.enabled && r.hours.length ? `Discord reminders go out ${r.hours.map(hoursLabel).join(', ')} before a war ends${r.includeCwl ? ' (CWL too)' : ''}, listing who still has attacks left. Link your Discord account on <a href="#/account">Your account</a> to be mentioned.` : 'Discord reminders are off.'}</p></section>`;
        return `<section class="card" id="reminders" aria-labelledby="ru-rem-h">
            <div class="card-head"><div><h2 class="card-title" id="ru-rem-h">War reminders</h2>
                <p class="card-sub">Posts who still has attacks left to a Discord channel before the war ends.</p></div></div>
            <div class="stack" style="gap:14px">
                <label class="check"><input type="checkbox" class="check-input" data-rem="enabled" ${r.enabled ? 'checked' : ''}> Send reminders</label>
                <div><p class="field-label">When</p>
                    <div class="chips" role="group" aria-label="Hours before the war ends">${REMINDER_HOURS.map(h => `<button type="button" class="chip" data-hour="${h}" aria-pressed="${r.hours.includes(h)}">${hoursLabel(h)} before end</button>`).join('')}</div></div>
                <label class="check"><input type="checkbox" class="check-input" data-rem="includeCwl" ${r.includeCwl ? 'checked' : ''}> CWL rounds too</label>
                <label class="check"><input type="checkbox" class="check-input" data-rem="mention" ${r.mention ? 'checked' : ''}> Mention players who linked their Discord account here</label>
                <div class="ru-hook">
                    <p class="field-label">Discord channel</p>
                    ${hook?.set
                        ? `<p class="note"><b class="up">Connected.</b> ${hook.source === 'secret' ? 'Set as a Worker secret (DISCORD_WEBHOOK_URL).' : `Added${hook.by?.name ? ` by ${esc(hook.by.name)}` : ''}${hook.at ? ` ${ago(hook.at)}` : ''}.`}</p>
                           <div class="row-wrap"><button type="button" class="btn btn-sm" data-hook="test">Send a test message</button>
                           ${hook.source === 'saved' ? '<button type="button" class="btn btn-sm btn-ghost" data-hook="remove">Remove</button>' : ''}</div>`
                        : `<p class="note">Not connected yet. In Discord: channel settings, Integrations, Webhooks, New Webhook, Copy Webhook URL. Paste it here; it's kept on the server and never shown again.</p>
                           <div class="row-wrap"><input class="input" style="flex:1;min-width:220px" type="url" data-hook-url placeholder="https://discord.com/api/webhooks/…" autocomplete="off" spellcheck="false">
                           <button type="button" class="btn btn-sm" data-hook="save">Connect</button></div>`}
                    <p class="note" data-hook-status></p>
                </div>
            </div>
        </section>`;
    };

    const bonusHtml = () => {
        const b = draft.bonus || { rankBy: 'stars', minAttacks: 4 };
        const avg = b.rankBy === 'avg';
        const link = `<a href="#/cwl/${encodeURIComponent(store.cwl?.[0]?.season || '')}/bonus">Clan War League, Bonus medals</a>`;
        return `<section class="card" aria-labelledby="ru-b-h">
        <div class="card-head"><h2 class="card-title" id="ru-b-h">CWL bonus medals</h2></div>
        ${editor ? `<div class="stack" style="gap:10px;margin-bottom:12px">
            <p class="field-label">Rank by default</p>
            <div class="seg" role="group" aria-label="Rank bonus medals by" data-seg="bnDefault">
                <button type="button" data-bonus-rank="stars" aria-pressed="${!avg}">Total stars</button>
                <button type="button" data-bonus-rank="avg" aria-pressed="${avg}">Stars per attack</button></div>
            ${avg ? `<label class="check">At least <select class="select" data-bonus-min style="width:auto;height:32px">${[1, 2, 3, 4, 5, 6, 7].map(n => `<option ${n === b.minAttacks ? 'selected' : ''}>${n}</option>`).join('')}</select> attacks to qualify</label>` : ''}
        </div>` : ''}
        <ol class="bn-steps"><li>${avg ? `<b>Most stars per attack</b> (at least ${b.minAttacks} attacks). Fair to players who were rested.` : '<b>Most stars</b> across the season. Rewards playing every round.'}</li><li><b>Then +/−:</b> attacks up minus attacks down.</li><li><b>Then average destruction.</b></li></ol>
        <p class="note">A missed attack rules a player out. Leaders can switch the ranking for a season and untick players who don't need a medal on ${link}.</p>
    </section>`;
    };

    const saveBar = () => editor ? `<div class="row-wrap ru-savebar">
        <button type="button" class="btn btn-primary" data-ru-save ${dirty ? '' : 'disabled'}>Save rules</button>
        <button type="button" class="btn btn-ghost" data-ru-undo ${dirty ? '' : 'hidden'}>Undo changes</button>
        <p class="note plan-status" data-ru-status>${store.rules.config.updatedBy ? `Last changed by ${esc(store.rules.config.updatedBy.name)} ${timeAgo(store.rules.config.updatedAt)}.` : 'These are the starting rules; change them to match your clan.'}</p>
    </div>` : '';

    const draw = () => {
        body.innerHTML = `${editor ? actionsHtml() : ''}
            <div class="grid-3">
                <div class="span-2 stack">${rulesHtml()}${saveBar()}</div>
                <div class="stack">${remindersHtml()}${bonusHtml()}</div>
            </div>`;
    };
    draw();

    /* ---------- events ---------- */
    const ruleAt = (el) => draft.rules[Number(el.closest('[data-rule]')?.dataset.rule)];
    body.addEventListener('change', (e) => {
        const t = e.target;
        const f = t.dataset.f;
        if (f) {
            const r = ruleAt(t);
            if (!r) return;
            if (f === 'enabled') r.enabled = t.checked;
            else if (f === 'value') r.value = Math.max(0, Math.round(Number(t.value) || 0));
            else r[f] = t.value;
            markDirty();
            if (f === 'metric' || f === 'enabled') draw();
        } else if (t.matches('[data-bonus-min]')) {
            draft.bonus = { ...(draft.bonus || { rankBy: 'avg' }), minAttacks: Number(t.value) };
            markDirty(); draw();
        } else if (t.dataset.rem) {
            draft.reminders[t.dataset.rem] = t.checked;
            markDirty();
        }
    });
    body.addEventListener('click', async (e) => {
        const t = e.target.closest('button');
        if (!t) return;
        if (t.dataset.bonusRank) {
            draft.bonus = { minAttacks: 4, ...(draft.bonus || {}), rankBy: t.dataset.bonusRank };
            dirty = true; draw();
        } else if (t.dataset.role) {
            const r = ruleAt(t);
            const on = t.getAttribute('aria-pressed') !== 'true';
            r.appliesTo = on ? [...new Set([...r.appliesTo, t.dataset.role])] : r.appliesTo.filter(x => x !== t.dataset.role);
            t.setAttribute('aria-pressed', String(on));
            markDirty();
        } else if (t.dataset.hour) {
            const h = Number(t.dataset.hour);
            const on = t.getAttribute('aria-pressed') !== 'true';
            draft.reminders.hours = on ? [...new Set([...draft.reminders.hours, h])].sort((a, b) => b - a) : draft.reminders.hours.filter(x => x !== h);
            t.setAttribute('aria-pressed', String(on));
            markDirty();
        } else if (t.dataset.del != null) {
            draft.rules.splice(Number(t.dataset.del), 1);
            dirty = true; draw();
        } else if (t.matches('[data-ru-add]')) {
            draft.rules.push({ id: newRuleId(draft.rules, 'war_missed', 'warn'), metric: 'war_missed', value: 1, action: 'warn', appliesTo: ['member'], enabled: true, note: '' });
            dirty = true; draw();
        } else if (t.matches('[data-ru-undo]')) {
            draft = clone(store.rules.config); dirty = false; draw();
        } else if (t.dataset.ruMore) {
            const id = t.dataset.ruMore;
            expanded.has(id) ? expanded.delete(id) : expanded.add(id);
            draw();
        } else if (t.matches('[data-ru-handled]')) {
            showHandled = !showHandled; draw();
        } else if (t.matches('[data-ru-save]')) {
            if (draft.rules.some(r => !r.appliesTo.length)) { setStatus('[data-ru-status]', 'Every rule needs at least one role.', 'down'); return; }
            // Ids follow the condition and action, so a changed rule asks again about members it flags.
            for (const r of draft.rules) if (!r.id.startsWith(`${r.action}-${r.metric.split('_')[0]}`)) r.id = newRuleId(draft.rules.filter(x => x !== r), r.metric, r.action);
            t.disabled = true;
            setStatus('[data-ru-status]', 'Saving…');
            try {
                await saveRules(draft);
                draft = clone(store.rules.config); dirty = false; draw();
                setStatus('[data-ru-status]', 'Saved.', 'up');
            } catch (err) {
                t.disabled = false;
                setStatus('[data-ru-status]', err.message, 'down');
            }
        } else if (t.dataset.actKey) {
            t.disabled = true;
            try { await setRuleAction(t.dataset.actKey, t.dataset.act || null); draw(); }
            catch (err) { t.disabled = false; setStatus('[data-ru-act-status]', err.message, 'down'); }
        } else if (t.dataset.hook) {
            const act = t.dataset.hook;
            t.disabled = true;
            try {
                if (act === 'save') {
                    const url = body.querySelector('[data-hook-url]').value.trim();
                    if (!url) throw new Error('Paste the webhook link first.');
                    await saveWebhook(url);
                    draw(); setStatus('[data-hook-status]', 'Connected. Send a test message to check the channel.', 'up');
                } else if (act === 'remove') {
                    await saveWebhook(null);
                    draw(); setStatus('[data-hook-status]', 'Removed.');
                } else {
                    await testWebhook();
                    t.disabled = false;
                    setStatus('[data-hook-status]', 'Test message sent. Check the channel.', 'up');
                }
            } catch (err) {
                t.disabled = false;
                setStatus('[data-hook-status]', err.message, 'down');
            }
        }
    });
}
