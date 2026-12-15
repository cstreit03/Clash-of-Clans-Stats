/**
 * Reusable UI pieces: segmented controls, chips, sortable tables, KPIs, export buttons.
 * Controls are plain buttons with aria-pressed so they work with keyboard and screen readers.
 */
import { esc, icons, prefs } from './util.js';
import { store, collectError } from './store.js';

/** Segmented control. options: [{ value, label }]; `submenu`: switches between a page's views (centred). */
export function seg(name, label, options, current, { submenu = false } = {}) {
    return `<div class="seg${submenu ? ' submenu' : ''}" role="group" aria-label="${esc(label)}" data-seg="${name}">${options.map(o =>
        `<button type="button" data-value="${esc(o.value)}" aria-pressed="${o.value === current}">${esc(o.label)}</button>`).join('')}</div>`;
}

/** Toggle chips (multi or single select). */
export function chips(name, label, options, selected) {
    const isOn = (v) => Array.isArray(selected) ? selected.includes(v) : selected === v;
    return `<div class="chips" role="group" aria-label="${esc(label)}" data-chips="${name}">${options.map(o =>
        `<button type="button" class="chip" data-value="${esc(o.value)}" aria-pressed="${isOn(o.value)}">${esc(o.label)}</button>`).join('')}</div>`;
}

/** Wires a seg/chips group: calls onChange(value) and updates pressed state. */
export function bindToggle(root, name, onChange) {
    const group = root.querySelector(`[data-seg="${name}"], [data-chips="${name}"]`);
    if (!group) return;
    group.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-value]');
        if (!btn) return;
        group.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        onChange(btn.dataset.value);
    });
}

export function select(name, label, options, current, { hideLabel = false } = {}) {
    return `<label class="field"><span class="${hideLabel ? 'sr-only' : ''}">${esc(label)}</span>
        <select class="select" data-select="${name}">${options.map(o =>
            `<option value="${esc(o.value)}" ${String(o.value) === String(current) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
}

export function bindSelect(root, name, onChange) {
    root.querySelector(`[data-select="${name}"]`)?.addEventListener('change', (e) => onChange(e.target.value));
}

/** Up/down chevrons; CSS highlights the active direction from the header's aria-sort. */
const SORT_ICON = '<svg class="sort-icon" viewBox="0 0 12 16" aria-hidden="true"><path class="s-up" d="M2.5 6.5 6 3l3.5 3.5"/><path class="s-down" d="M2.5 9.5 6 13l3.5-3.5"/></svg>';

let msCount = 0;

/**
 * Searchable multi-select (ARIA combobox + listbox). Type to filter, Enter or
 * click to toggle, Backspace removes the last pick, Escape closes.
 * options: [{ value, label, sub? }]; onChange(selectedValues).
 */
export function mountMultiSelect(container, { label, placeholder = 'Search…', options, selected = [], onChange }) {
    const id = `ms${++msCount}`;
    let picked = [...selected], query = '', open = false, active = 0;
    const byValue = new Map(options.map(o => [o.value, o]));

    container.innerHTML = `<div class="ms">
        <label class="sr-only" for="${id}-input">${esc(label)}</label>
        <div class="ms-control">
            <span class="ms-chips"></span>
            <input id="${id}-input" class="ms-input" type="text" autocomplete="off" placeholder="${esc(placeholder)}"
                role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list">
        </div>
        <ul class="ms-list" id="${id}-list" role="listbox" aria-multiselectable="true" aria-label="${esc(label)}" hidden></ul>
    </div>`;
    const input = container.querySelector('.ms-input');
    const list = container.querySelector('.ms-list');
    const chipsEl = container.querySelector('.ms-chips');

    const matches = () => {
        const q = query.trim().toLowerCase();
        return options.filter(o => !q || o.label.toLowerCase().includes(q) || (o.sub || '').toLowerCase().includes(q));
    };
    const renderChips = () => {
        chipsEl.innerHTML = picked.map(v => `<span class="ms-chip">${esc(byValue.get(v)?.label ?? v)}
            <button type="button" data-remove="${esc(v)}" aria-label="Remove ${esc(byValue.get(v)?.label ?? v)}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></button></span>`).join('');
        input.placeholder = picked.length ? '' : placeholder;
    };
    const renderList = () => {
        const items = matches();
        active = Math.min(active, Math.max(0, items.length - 1));
        list.innerHTML = items.length ? items.map((o, i) => `<li id="${id}-opt-${i}" role="option" class="ms-option${i === active ? ' active' : ''}"
            aria-selected="${picked.includes(o.value)}" data-value="${esc(o.value)}">
            <span class="ms-check" aria-hidden="true"></span><span class="ms-label">${esc(o.label)}</span>${o.sub ? `<span class="ms-sub">${esc(o.sub)}</span>` : ''}</li>`).join('')
            : '<li class="ms-empty" role="presentation">No matches</li>';
        input.setAttribute('aria-activedescendant', items.length ? `${id}-opt-${active}` : '');
        list.querySelector('.ms-option.active')?.scrollIntoView({ block: 'nearest' });
    };
    const setOpen = (v) => {
        open = v;
        list.hidden = !v;
        input.setAttribute('aria-expanded', String(v));
        if (v) renderList();
    };
    const toggle = (value) => {
        picked = picked.includes(value) ? picked.filter(v => v !== value) : [...picked, value];
        renderChips();
        if (open) renderList();
        onChange(picked);
    };

    input.addEventListener('focus', () => setOpen(true));
    input.addEventListener('input', () => { query = input.value; active = 0; setOpen(true); });
    input.addEventListener('keydown', (e) => {
        const items = matches();
        if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) setOpen(true); else { active = Math.min(items.length - 1, active + 1); renderList(); } }
        else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); renderList(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (open && items[active]) toggle(items[active].value); }
        else if (e.key === 'Escape') { setOpen(false); }
        else if (e.key === 'Backspace' && !input.value && picked.length) { toggle(picked[picked.length - 1]); }
    });
    // Keep the list open while picking several members (mouse and touch):
    // pointerdown flags the pick so the input's blur doesn't close the list.
    let picking = false;
    list.addEventListener('pointerdown', (e) => { e.preventDefault(); picking = true; });
    list.addEventListener('click', (e) => {
        const li = e.target.closest('[data-value]');
        picking = false;
        if (!li) return;
        toggle(li.dataset.value);
        input.focus({ preventScroll: true });
    });
    chipsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove]');
        if (btn) { toggle(btn.dataset.remove); input.focus(); }
    });
    container.querySelector('.ms-control').addEventListener('mousedown', (e) => {
        if (e.target === e.currentTarget || e.target === chipsEl) { e.preventDefault(); input.focus(); }
    });
    const outside = (e) => { if (!container.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    input.addEventListener('blur', () => setTimeout(() => { if (!picking && !container.contains(document.activeElement)) setOpen(false); }, 0));

    renderChips();
    return {
        clear() { picked = []; renderChips(); if (open) renderList(); onChange(picked); },
        destroy() { document.removeEventListener('mousedown', outside); }
    };
}

export function kpi(label, value, sub = '', subClass = '') {
    return `<div class="kpi"><p class="kpi-label">${label}</p><p class="kpi-value">${value}</p>${sub ? `<p class="kpi-sub ${subClass}">${sub}</p>` : ''}</div>`;
}

export function empty(title, text = '') {
    return `<div class="empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;
}

export function exportButtons() {
    return `<div class="row no-print">
        <button type="button" class="btn" data-export="xlsx">${icons.excel}<span>Excel</span></button>
        <button type="button" class="btn" data-export="pdf">${icons.pdf}<span>PDF</span></button>
    </div>`;
}

/**
 * Pagination bar: "1–10 of 139 wars · ‹ 1 2 3 … 14 ›".
 */
/**
 * Page numbers to show, always exactly `slots` entries (null = gap) once there
 * are more pages than slots, so the pager never changes width between pages.
 */
function pageSlots(page, pages, slots) {
    const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    if (pages <= slots) return range(1, pages);
    if (slots === 5) {
        if (page <= 3) return [1, 2, 3, null, pages];
        if (page >= pages - 2) return [1, null, pages - 2, pages - 1, pages];
        return [1, null, page, null, pages];
    }
    if (page <= 4) return [1, 2, 3, 4, 5, null, pages];
    if (page >= pages - 3) return [1, null, ...range(pages - 4, pages)];
    return [1, null, page - 1, page, page + 1, null, pages];
}

/** Narrow hosts (phones, half-width cards) get the stacked 5-slot pager. */
const isNarrow = (container) => container.clientWidth < 520;

function pagerHtml(page, pageSize, total, noun, narrow) {
    const pages = Math.ceil(total / pageSize);
    if (pages <= 1) return '';
    const first = (page - 1) * pageSize + 1, last = Math.min(total, page * pageSize);
    const items = pageSlots(page, pages, narrow ? 5 : 7).map(n => n === null
        ? '<span class="pager-gap" aria-hidden="true">…</span>'
        : `<button type="button" class="pager-num" data-page="${n}" ${n === page ? 'aria-current="page"' : ''} aria-label="Page ${n}">${n}</button>`);
    return `<nav class="pager no-print ${narrow ? 'narrow' : ''}" aria-label="Pages of ${esc(noun)}">
        <span class="note" role="status">${first}–${last} of ${total} ${esc(noun)}</span>
        <div class="pager-btns">
            <button type="button" class="pager-num" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>
            ${items.join('')}
            <button type="button" class="pager-num" data-page="${page + 1}" ${page === pages ? 'disabled' : ''} aria-label="Next page">›</button>
        </div>
    </nav>`;
}

function onPage(container, getState, redraw, signal) {
    container.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-page]');
        if (!btn || btn.disabled || !container.contains(btn)) return;
        getState().page = +btn.dataset.page;
        redraw();
        // Bring the top of the list back into view and keep keyboard focus in the pager.
        if (container.getBoundingClientRect().top < 0) container.scrollIntoView({ block: 'start' });
        container.querySelector('.pager [aria-current="page"]')?.focus({ preventScroll: true });
    }, { signal });
}

/** Keeps a paged block at the tallest height it has shown, so the last page doesn't shrink the page. */
function holdHeight(el, st) {
    if (!el) return;
    el.style.minHeight = st.minHeight ? `${st.minHeight}px` : '';
    st.minHeight = Math.max(st.minHeight || 0, el.offsetHeight);
    el.style.minHeight = `${st.minHeight}px`;
}

/**
 * A paged list of pre-rendered items (rows, cards), `pageSize` per page.
 * Returns { setItems(htmlItems) }; filters call setItems, which goes back to page 1.
 */
export function mountPagedList(container, { className = '', pageSize = 10, noun = 'items', emptyHtml = '<p class="empty">Nothing to show.</p>' } = {}) {
    const st = { items: [], page: 1, minHeight: 0 };
    const draw = () => {
        if (!st.items.length) { container.innerHTML = emptyHtml; return; }
        const start = (st.page - 1) * pageSize;
        container.innerHTML = `<div class="${className}">${st.items.slice(start, start + pageSize).join('')}</div>${pagerHtml(st.page, pageSize, st.items.length, noun, isNarrow(container))}`;
        if (st.items.length > pageSize) holdHeight(container.firstElementChild, st);
    };
    onPage(container, () => st, draw);
    return {
        setItems(items) { st.items = items; st.page = 1; st.minHeight = 0; draw(); }
    };
}

/**
 * Sortable, accessible data table, `limit` rows per page.
 * columns: [{ key, label, num?, value(row), render?(row), sticky?, title? }]
 * Returns { setRows(rows), getSorted() } and renders into `container`.
 */
/**
 * `detail` (optional) makes rows expandable: { id: row -> string, label: row -> string, render: row -> html }.
 * A toggle button goes in the first column; an open row gets a full-width row under it
 * that stays in view while the table scrolls sideways. Clicking anywhere on the row opens it too.
 *
 * Phones: one line per row (title and the sorted value); tapping a line opens a sheet from the
 * bottom with every value (`detail.sheet(row)` adds a summary at its top). The list's heading
 * picks the sort. `phone: 'table'` keeps the scrolling table (grids that only read as a grid);
 * everyone can switch between list and table. `phoneTitle(row)` (on the title column) is the
 * line's title without links, since the whole line is a button.
 */
const PHONE = '(max-width: 600px)';

/**
 * The phone sheet: one for the whole page, opened by a list line. Closes with the Close button
 * (at the bottom, in thumb reach), a tap on the dimmed page, a swipe down, or Escape; focus
 * goes back to the line that opened it.
 */
let sheetEl = null, sheetOpener = null;
function ensureSheet() {
    if (sheetEl) return sheetEl;
    sheetEl = document.createElement('div');
    sheetEl.className = 'tsheet-layer';
    sheetEl.hidden = true;
    sheetEl.innerHTML = `<div class="tsheet-backdrop" data-close></div>
        <section class="tsheet" role="dialog" aria-modal="true" tabindex="-1">
            <div class="tsheet-grip" aria-hidden="true"></div>
            <div class="tsheet-body"></div>
            <div class="tsheet-foot"><button type="button" class="tsheet-close" data-close>Close</button></div>
        </section>`;
    document.body.appendChild(sheetEl);
    sheetEl.addEventListener('click', (e) => { if (e.target.closest('[data-close]') || e.target.closest('.tsheet-body a[href]')) closeSheet(); });
    sheetEl.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); closeSheet(); return; }
        if (e.key !== 'Tab') return;
        // Keep keyboard focus inside the sheet while it is open.
        const f = [...sheetEl.querySelectorAll('.tsheet a[href], .tsheet button, .tsheet input, .tsheet select')].filter(x => !x.disabled);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
        else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
    });
    // Swipe down (from the grip, or anywhere once the sheet's content is scrolled to the top) closes it.
    const sheet = sheetEl.querySelector('.tsheet'), body = sheetEl.querySelector('.tsheet-body');
    let y0 = null, dy = 0;
    sheet.addEventListener('touchstart', (e) => { y0 = body.scrollTop <= 0 || e.target.closest('.tsheet-grip') ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
    sheet.addEventListener('touchmove', (e) => {
        if (y0 == null) return;
        dy = Math.max(0, e.touches[0].clientY - y0);
        sheet.style.transform = dy ? `translateY(${dy}px)` : '';
    }, { passive: true });
    sheet.addEventListener('touchend', () => {
        if (y0 == null) return;
        sheet.style.transform = '';
        if (dy > 90) closeSheet();
        y0 = null; dy = 0;
    });
    window.addEventListener('hashchange', () => closeSheet());
    return sheetEl;
}
function openSheet(html, opener, label) {
    const el = ensureSheet();
    el.querySelector('.tsheet-body').innerHTML = html;
    el.querySelector('.tsheet').setAttribute('aria-label', label || 'Details');
    el.querySelector('.tsheet-body').scrollTop = 0;
    sheetOpener = opener;
    el.hidden = false;
    document.documentElement.classList.add('sheet-open');
    requestAnimationFrame(() => el.classList.add('show'));
    el.querySelector('.tsheet').focus({ preventScroll: true });
}
function closeSheet() {
    if (!sheetEl || sheetEl.hidden) return;
    sheetEl.classList.remove('show');
    sheetEl.hidden = true;
    document.documentElement.classList.remove('sheet-open');
    if (sheetOpener?.isConnected) sheetOpener.focus({ preventScroll: true });
    sheetOpener = null;
}
const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const phoneList = () => prefs.get('phoneTables', 'cards') !== 'table';

export function mountTable(container, { columns, rows, sort, caption, rowClass, limit = 10, noun = 'rows', detail = null, onSort = null, phone = 'cards' }) {
    let state = { rows, sort: sort || null, page: 1, widths: null, minHeight: 0, open: new Set(detail?.open || []) };
    // Mounting again into the same box replaces the earlier table's listeners (else a click would toggle twice).
    container._mountTable?.abort();
    const ac = new AbortController();
    container._mountTable = ac;
    const { signal } = ac;

    const sorted = () => {
        if (!state.sort) return state.rows;
        const col = columns.find(c => c.key === state.sort.key);
        const dir = state.sort.dir === 'asc' ? 1 : -1;
        return [...state.rows].sort((a, b) => {
            const va = col.value(a), vb = col.value(b);
            if (va == null && vb == null) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
        });
    };

    const tableHtml = (list, widths, withDetail = true) => `<table class="table" ${widths ? `style="table-layout:fixed;width:max(100%, ${widths.reduce((a, b) => a + b, 0)}px)"` : ''}>
            ${widths ? `<colgroup>${widths.map(w => `<col style="width:${w}px">`).join('')}</colgroup>` : ''}
            ${caption ? `<caption class="sr-only">${esc(caption)}</caption>` : ''}
            <thead><tr>${columns.map(c => {
                const ariaSort = state.sort?.key === c.key ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
                const cls = [c.num ? 'num' : '', c.sticky ? 'sticky-col' : ''].join(' ');
                return `<th scope="col" class="${cls}" aria-sort="${ariaSort}" ${c.title ? `title="${esc(c.title)}"` : ''}>${c.sortable === false ? esc(c.label)
                    : `<button type="button" class="sort-btn" data-sort="${c.key}">${esc(c.label)}${SORT_ICON}</button>`}</th>`;
            }).join('')}</tr></thead>
            <tbody>${list.length === 0 ? `<tr><td colspan="${columns.length}" class="muted center">No data</td></tr>` : list.map(r => {
                const id = detail ? String(detail.id(r)) : null;
                const open = withDetail && id != null && state.open.has(id);
                const toggle = detail ? `<button type="button" class="row-toggle" data-expand="${esc(id)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} details for ${esc(detail.label(r))}">${CHEVRON}</button>` : '';
                return `<tr class="${[rowClass ? rowClass(r) : '', open ? 'is-open' : '', detail ? 'expandable' : ''].join(' ')}"${detail ? ` data-row="${esc(id)}"` : ''}>${columns.map((c, i) =>
                    `<td class="${[c.num ? 'num' : '', c.sticky ? 'sticky-col' : '', c.className || ''].join(' ')}">${i === 0 && toggle ? `<div class="row-toggle-cell">${toggle}<div class="min-w-0">${c.render ? c.render(r) : esc(c.value(r) ?? '—')}</div></div>` : c.render ? c.render(r) : esc(c.value(r) ?? '—')}</td>`).join('')}</tr>${open
                    ? `<tr class="row-detail"><td colspan="${columns.length}"><div class="row-detail-inner">${detail.render(r)}</div></td></tr>` : ''}`;
            }).join('')}</tbody>
        </table>`;

    // Column widths come from every row (not just this page) so columns don't
    // shift between pages: lay the whole table out invisibly once and measure it.
    const measure = (all) => {
        const probe = document.createElement('div');
        probe.className = 'table-wrap';
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;left:0;top:0;width:auto;overflow:visible';
        probe.innerHTML = tableHtml(all, null, false);
        container.appendChild(probe);
        const widths = [...probe.querySelectorAll('thead th')].map(th => Math.ceil(th.getBoundingClientRect().width));
        probe.remove();
        return widths;
    };

    const cell = (c, r) => c.render ? c.render(r) : esc(c.value(r) ?? '—');
    const modeSwitch = (toTable) => `<button type="button" class="linklike tlist-switch" data-tmode="${toTable ? 'table' : 'cards'}">${toTable ? 'Show as a table' : 'Show as a list'}</button>`;
    // The line's title column: the pinned (player) column, else the first text column.
    const titleCol = columns.find(c => c.sticky) || columns.find(c => !c.num && c.label) || columns[0];
    const rowId = (r) => String(detail ? detail.id(r) : r.tag ?? r.id ?? state.rows.indexOf(r));
    const listHtml = (list) => {
        const sortable = columns.filter(c => c.sortable !== false && c.label);
        const sortCol = state.sort ? columns.find(c => c.key === state.sort.key) : null;
        const shown = sortCol && sortCol !== titleCol ? sortCol : columns.find(c => c !== titleCol && c.num && c.label) || null;
        const head = `<div class="tlist-head">
            <span>${esc(titleCol.label)}</span>
            ${sortable.length > 1 ? `<span class="tlist-sort">
                <label><span class="sr-only">Sort by</span><select data-tsort>${state.sort ? '' : '<option value="" selected>Default order</option>'}${sortable.map(c =>
                    `<option value="${esc(c.key)}" ${state.sort?.key === c.key ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>
                ${state.sort ? `<button type="button" class="tlist-dir" data-tdir aria-label="${state.sort.dir === 'asc' ? 'Lowest first; switch to highest first' : 'Highest first; switch to lowest first'}">${state.sort.dir === 'asc' ? '↑' : '↓'}</button>` : ''}
            </span>` : `<span>${esc(shown?.label || '')}</span>`}
        </div>`;
        if (!list.length) return `${head}<p class="muted center tcards-empty">No data</p>`;
        return `${head}<ul class="tlist" aria-label="${esc(caption || noun)}">${list.map(r => {
            const title = titleCol.phoneTitle ? titleCol.phoneTitle(r) : esc(titleCol.value(r) ?? '');
            return `<li><button type="button" class="trow ${rowClass ? rowClass(r) : ''}" data-open="${esc(rowId(r))}" aria-haspopup="dialog">
                <span class="trow-title">${title}</span>
                ${shown ? `<span class="trow-val">${cell(shown, r)}</span>` : ''}
                <span class="trow-chev" aria-hidden="true">${CHEVRON}</span>
            </button></li>`;
        }).join('')}</ul>`;
    };
    const sheetHtml = (r) => {
        const rest = columns.filter(c => c !== titleCol && c.label && c.phone !== false);
        return `<div class="tsheet-title">${cell(titleCol, r)}</div>
            ${detail?.sheet ? `<div class="tsheet-summary">${detail.sheet(r)}</div>` : ''}
            ${rest.length ? `<div class="tsheet-sec"><h3>${detail?.sheet ? 'Other stats' : 'Details'}</h3><dl class="tsheet-list">${rest.map(c =>
                `<div><dt>${esc(c.label)}</dt><dd>${cell(c, r)}</dd></div>`).join('')}</dl></div>` : ''}`;
    };
    const asList = () => phone !== 'table' && window.matchMedia(PHONE).matches && phoneList();

    const render = () => {
        if (asList()) {
            const all = sorted();
            state.page = Math.min(state.page, Math.max(1, Math.ceil(all.length / limit)));
            const list = all.slice((state.page - 1) * limit, state.page * limit);
            container.innerHTML = `${listHtml(list)}${pagerHtml(state.page, limit, all.length, noun, true)}${modeSwitch(true)}`;
            return;
        }
        const all = sorted();
        const paged = all.length > limit;
        state.page = Math.min(state.page, Math.max(1, Math.ceil(all.length / limit)));
        const list = all.slice((state.page - 1) * limit, state.page * limit);
        if (paged && !state.widths) state.widths = measure(all);
        // Redrawing replaces the scroll box: keep the reader where they had scrolled sideways.
        const scrollX = container.querySelector('.table-wrap')?.scrollLeft || 0;
        const switchBack = phone !== 'table' && window.matchMedia(PHONE).matches ? `<div class="tlist-switch-top">${modeSwitch(false)}</div>` : '';
        container.innerHTML = `${switchBack}<div class="table-wrap">${tableHtml(list, paged ? state.widths : null)}</div>${pagerHtml(state.page, limit, all.length, noun, isNarrow(container))}`;
        const wrap = container.querySelector('.table-wrap');
        if (scrollX && wrap) wrap.scrollLeft = scrollX;
        // Open details are as wide as the visible box, not the whole table.
        if (detail && wrap) wrap.style.setProperty('--detail-w', `${wrap.clientWidth}px`);
        if (paged) holdHeight(wrap, state);
    };
    // Widths depend on the viewport width (name columns are narrower on phones). Phones also
    // fire resize when the address bar slides in or out while scrolling: that only changes the
    // height, so it is ignored (redrawing then would throw away the sideways scroll).
    let resizeTimer, lastWidth = window.innerWidth;
    const onResize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => {
        if (!container.isConnected) return ac.abort();
        if (window.innerWidth === lastWidth) return;
        lastWidth = window.innerWidth;
        state.widths = null; state.minHeight = 0; render();
    }, 200); };
    window.addEventListener('resize', onResize, { signal });
    onPage(container, () => state, render, signal);

    // Cards / Table applies to every table on the page.
    window.addEventListener('tablemode', () => { state.widths = null; state.minHeight = 0; render(); }, { signal });
    container.addEventListener('change', (e) => {
        if (!e.target.matches('[data-tsort]')) return;
        const col = columns.find(c => c.key === e.target.value);
        if (!col) return;
        state.sort = { key: col.key, dir: col.num ? 'desc' : 'asc' };
        onSort?.(state.sort);
        state.page = 1;
        render();
        container.querySelector('[data-tsort]')?.focus();
    }, { signal });

    container.addEventListener('click', (e) => {
        const mode = e.target.closest('[data-tmode]');
        if (mode) {
            prefs.set('phoneTables', mode.dataset.tmode);
            window.dispatchEvent(new Event('tablemode'));
            container.querySelector('[data-tmode]')?.focus();
            return;
        }
        const openBtn = e.target.closest('[data-open]');
        if (openBtn) {
            const r = sorted().find(x => rowId(x) === openBtn.dataset.open);
            if (r) openSheet(sheetHtml(r), openBtn, detail ? detail.label(r) : String(titleCol.value(r) ?? ''));
            return;
        }
        if (e.target.closest('[data-tdir]')) {
            if (!state.sort) return;
            state.sort = { ...state.sort, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' };
            onSort?.(state.sort);
            state.page = 1;
            render();
            container.querySelector('[data-tdir]')?.focus();
            return;
        }
        // A click anywhere on an expandable row opens it, except on its links and controls.
        const rowEl = e.target.closest('[data-row]');
        const onControl = e.target.closest('a, button, input, select, label, summary, .row-detail');
        const ex = e.target.closest('[data-expand]') || (rowEl && !onControl && !getSelection()?.toString() ? rowEl.querySelector('[data-expand]') : null);
        if (ex) {
            const id = ex.dataset.expand;
            if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
            state.minHeight = 0;
            render();
            container.querySelector(`[data-expand="${CSS.escape(id)}"]`)?.focus();
            return;
        }
        const btn = e.target.closest('[data-sort]');
        if (!btn) return;
        const key = btn.dataset.sort;
        const col = columns.find(c => c.key === key);
        const firstDir = col.num ? 'desc' : 'asc';
        state.sort = state.sort?.key === key
            ? { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' }
            : { key, dir: firstDir };
        onSort?.(state.sort);
        state.page = 1;
        render();
        container.querySelector(`[data-sort="${key}"]`)?.focus();
    }, { signal });

    render();
    return {
        setRows(rows) { state.rows = rows; state.page = 1; state.widths = null; state.minHeight = 0; render(); },
        openIds: () => [...state.open],
        getSorted: sorted
    };
}

/** Plain-text cell values for exports, from the same column definitions. */
export function tableData(columns, rows) {
    const cols = columns.filter(c => c.export !== false);
    return {
        header: cols.map(c => c.exportLabel || c.label),
        body: rows.map(r => cols.map(c => {
            const v = c.exportValue ? c.exportValue(r) : c.value(r);
            return v == null ? '' : v;
        }))
    };
}

/** Shown on any page when nothing has been collected yet. */
export function noDataMessage() {
    const err = collectError();
    const collecting = store.status?.lastCollect && !store.status.lastCollect.finishedAt;
    return `<div class="card empty"><strong>${err ? 'Data collection is failing' : 'No data collected yet'}</strong>${
        err ? esc(err) : collecting ? 'Collecting the first data from Clash of Clans…' : 'The first collection runs within the hour.'}</div>`;
}
