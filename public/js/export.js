/**
 * Excel and PDF export, branded like the site: a dark header band with the
 * clan's badge, name and tag, gold accents and dark table headers.
 * Libraries load on first use so normal page loads stay light.
 */
import { store } from './store.js';
import { cssVar } from './charts.js';

// Exact CDN files with Subresource Integrity hashes (sha384 of the file; keep the
// URLs in sync with the script-src list in public/_headers).
const LIBS = {
    xlsx: [['https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js', 'sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz']],
    pdf: [
        ['https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'sha384-JcnsjUPPylna1s1fvi1u12X5qjY5OL56iySh75FdtrwhO/SWXgMjoVqcKyIIWOLk'],
        ['https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js', 'sha384-fCAW/rDWORTbQXSiB7mOg0QtQ5c+r0f544y6XoKjuVva0nMBlCpNUjiFeG5iMdS3']
    ]
};
const loaded = {};

function loadScript([src, integrity]) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.integrity = integrity;
        s.crossOrigin = 'anonymous';
        s.referrerPolicy = 'no-referrer';
        s.src = src;
        s.onload = resolve;
        s.onerror = () => reject(new Error(`Could not load ${src}`));
        document.head.appendChild(s);
    });
}

async function ensure(lib) {
    // A failed load (offline, or an integrity mismatch) is retried on the next click.
    loaded[lib] ??= LIBS[lib].reduce((p, file) => p.then(() => loadScript(file)), Promise.resolve())
        .catch(e => { delete loaded[lib]; throw e; });
    return loaded[lib];
}

/* ---------------- Branding ---------------- */

/** The site's dark theme and gold accent (public/css/app.css). */
const THEME = {
    band: '12151C', band2: '212633', line: 'DDE1E7', zebra: 'F5F6F8',
    text: '12151B', muted: '5C6474', bandMuted: '9AA3B2', gold: 'D9A21B', goldLight: 'E9B949'
};
const rgb = (hex) => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));

/**
 * The clan's badge as a 256px, 8-bit PNG data URL, or null. Fetched through
 * /api/clan-badge (the CDN sends no CORS headers) and redrawn on a canvas, since
 * the CDN's PNGs can be 16-bit, which the PDF library can't read.
 */
let badgeMemo;
function clanBadge() {
    badgeMemo ??= fetch('api/clan-badge')
        .then(r => r.ok ? r.blob() : null)
        .then(b => b && new Promise((resolve) => {
            const img = new Image();
            const src = URL.createObjectURL(b);
            img.onload = () => {
                const c = document.createElement('canvas');
                c.width = c.height = 256;
                c.getContext('2d').drawImage(img, 0, 0, 256, 256);
                URL.revokeObjectURL(src);
                resolve(c.toDataURL('image/png'));
            };
            img.onerror = () => { URL.revokeObjectURL(src); resolve(null); };
            img.src = src;
        }))
        .catch(() => null)
        .then(d => { if (!d) badgeMemo = undefined; return d; });
    return badgeMemo;
}

function brand() {
    const c = store.clan;
    if (!c) return { name: 'Clan Stats', line: '' };
    const count = (c.memberList || []).length;
    return { name: c.name, line: [c.tag, c.clanLevel && `Level ${c.clanLevel}`, count && `${count} members`].filter(Boolean).join('  ·  ') };
}

const exportedAt = () => new Date().toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const isFormula = (c) => c && typeof c === 'object' && 'f' in c;

/**
 * The PDF's built-in font only covers Latin-1: accents are dropped
 * (Việt -> Viet) and other scripts fall back to '?'.
 */
const PUNCT = { '\u2013': '-', '\u2014': '-', '\u2212': '-', '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2026': '...', '\u2022': '\xb7', '\u221e': 'inf' };
const pdfText = (v) => typeof v !== 'string' ? v : v.replace(/[\u2013\u2014\u2212\u2018\u2019\u201c\u201d\u2026\u2022\u221e]/g, ch => PUNCT[ch]).normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
/** A table cell for the PDF: formulas show their value, numbers get thousands separators. */
const pdfCell = (c) => {
    const v = isFormula(c) ? c.v : c;
    return typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : pdfText(v);
};

/** Per column: true when every filled cell is a number (or formula), so it is right-aligned. */
const numericCols = (header, body) => header.map((_, i) => body.some(r => r[i] !== '' && r[i] != null)
    && body.every(r => r[i] === '' || r[i] == null || typeof r[i] === 'number' || isFormula(r[i])));

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const stamp = () => new Date().toISOString().slice(0, 10);

function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/* ---------------- Excel ---------------- */

/** Every sheet's table starts on this row, under the header band: header here, data from the next row. */
export const XLSX_HEADER_ROW = 6;
export const XLSX_FIRST_ROW = XLSX_HEADER_ROW + 1;

const BADGE_PX = 64;
/** Column width (characters) to pixels, as Excel draws Calibri 11. */
const colPx = (w) => Math.trunc(w * 7 + 5);

/**
 * sheets: [{ name, header: [...], body: [[...]], cols?: [widths] }]
 * A body cell may be { f: 'FORMULA', v: cachedValue } to write a live formula
 * (row numbers start at XLSX_FIRST_ROW).
 * subtitle: shown under the report title on every sheet.
 */
export async function exportExcel(title, sheets, { subtitle = '' } = {}) {
    const [, badge] = await Promise.all([ensure('xlsx'), clanBadge()]);
    const { Workbook } = window.ExcelJS;
    const wb = new Workbook();
    wb.creator = 'Clan Stats';
    wb.title = title;
    const b = brand();
    const badgeId = badge ? wb.addImage({ base64: badge, extension: 'png' }) : null;
    const when = `Exported ${exportedAt()}`;
    const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${argb}` } });
    const font = (o) => ({ name: 'Calibri', size: 11, color: { argb: `FF${THEME.text}` }, ...o, ...(o.color ? { color: { argb: `FF${o.color}` } } : {}) });

    for (const sheet of sheets) {
        const n = sheet.header.length;
        const ws = wb.addWorksheet(sheet.name.slice(0, 31).replace(/[*?:\\/[\]]/g, '-'), {
            properties: { tabColor: { argb: `FF${THEME.gold}` } },
            views: [{ state: 'frozen', ySplit: XLSX_HEADER_ROW, showGridLines: false }],
            pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${XLSX_HEADER_ROW}:${XLSX_HEADER_ROW}` }
        });
        const widths = (sheet.cols || sheet.header.map(h => Math.max(10, String(h).length + 2))).slice(0, n);
        while (widths.length < n) widths.push(10);
        // The band is at least ~560px wide so the clan name and badge never overlap.
        const band = [...widths];
        while (band.reduce((s, w) => s + colPx(w), 0) < 560) band.push(12);
        band.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

        // Header band: rows 1-4 dark, row 5 a thin gold line.
        [24, 18, 22, 16, 4].forEach((h, i) => { ws.getRow(i + 1).height = h; });
        for (let r = 1; r <= 5; r++) for (let c = 1; c <= band.length; c++) ws.getCell(r, c).fill = fill(r === 5 ? THEME.gold : THEME.band);

        // Badge at the right end of the band; text runs up to the column before it.
        const px = band.map(colPx);
        const total = px.reduce((s, w) => s + w, 0);
        const left = total - BADGE_PX - 10;
        let col = 0, acc = 0;
        while (col < px.length - 1 && acc + px[col] <= left) acc += px[col++];
        const textTo = badgeId != null ? Math.max(1, col) : band.length;
        const line = (r, text, f) => {
            if (textTo > 1) ws.mergeCells(r, 1, r, textTo);
            const cell = ws.getCell(r, 1);
            cell.value = text;
            cell.font = font(f);
            cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        };
        line(1, b.name, { size: 16, bold: true, color: 'FFFFFF' });
        line(2, b.line, { size: 10, color: THEME.bandMuted });
        line(3, sheets.length > 1 && sheet.name !== title ? `${title}  ·  ${sheet.name}` : title, { size: 13, bold: true, color: THEME.goldLight });
        line(4, [subtitle, when].filter(Boolean).join('  ·  '), { size: 9, color: THEME.bandMuted });
        if (badgeId != null) {
            ws.addImage(badgeId, {
                tl: { nativeCol: col, nativeColOff: (left - acc) * 9525, nativeRow: 0, nativeRowOff: 8 * 9525 },
                ext: { width: BADGE_PX, height: BADGE_PX },
                editAs: 'absolute'
            });
        }

        // Table.
        const head = ws.getRow(XLSX_HEADER_ROW);
        head.height = sheet.header.some((h, i) => String(h).length + 1 > widths[i]) ? 32 : 22;
        // Number columns get right-aligned headers, like their values.
        const numeric = numericCols(sheet.header, sheet.body);
        sheet.header.forEach((h, i) => {
            const cell = head.getCell(i + 1);
            cell.value = h;
            cell.font = font({ bold: true, color: 'FFFFFF' });
            cell.fill = fill(THEME.band2);
            cell.alignment = { vertical: 'middle', wrapText: true, horizontal: numeric[i] ? 'right' : 'left' };
            cell.border = { bottom: { style: 'medium', color: { argb: `FF${THEME.gold}` } } };
        });
        sheet.body.forEach((row, r) => {
            const xr = ws.getRow(XLSX_FIRST_ROW + r);
            row.forEach((v, c) => {
                const cell = xr.getCell(c + 1);
                cell.value = isFormula(v) ? { formula: v.f, result: v.v ?? 0 } : v === '' ? null : v;
                cell.font = font({});
                cell.border = { bottom: { style: 'thin', color: { argb: `FF${THEME.line}` } } };
                if (r % 2) cell.fill = fill(THEME.zebra);
                cell.alignment = { vertical: 'middle' };
                if (Number.isInteger(v) && Math.abs(v) >= 1000) cell.numFmt = '#,##0';
            });
        });
        if (n && sheet.body.length) ws.autoFilter = { from: { row: XLSX_HEADER_ROW, column: 1 }, to: { row: XLSX_HEADER_ROW + sheet.body.length, column: n } };
    }
    const buf = await wb.xlsx.writeBuffer();
    download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${slug(title)}-${stamp()}.xlsx`);
}

/* ---------------- PDF ---------------- */

const BAND_H = 62;
const TOP = BAND_H + 26;

/** The header band and footer, drawn on every page once the content is laid out. */
function drawChrome(doc, badge, b) {
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    const pages = doc.getNumberOfPages();
    const when = pdfText(`Exported ${exportedAt()}`);
    for (let i = 1; i <= pages; i++) {
        doc.setPage(i);
        doc.setFillColor(...rgb(THEME.band)); doc.rect(0, 0, W, BAND_H, 'F');
        doc.setFillColor(...rgb(THEME.gold)); doc.rect(0, BAND_H, W, 3, 'F');
        let x = 40;
        if (badge) {
            try { doc.addImage(badge, 'PNG', 36, 9, 44, 44, 'clan-badge'); x = 90; } catch { /* unreadable image: name only */ }
        }
        doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
        doc.text(pdfText(b.name), x, 30);
        doc.setTextColor(...rgb(THEME.bandMuted)); doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
        if (b.line) doc.text(pdfText(b.line), x, 45);
        doc.setTextColor(...rgb(THEME.goldLight)); doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
        doc.text('CLAN STATS', W - 40, 30, { align: 'right' });
        doc.setTextColor(...rgb(THEME.bandMuted)); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
        doc.text(when, W - 40, 45, { align: 'right' });

        doc.setDrawColor(...rgb(THEME.line)); doc.setLineWidth(0.5); doc.line(40, H - 28, W - 40, H - 28);
        doc.setTextColor(...rgb(THEME.muted)); doc.setFontSize(8);
        doc.text(pdfText(`${b.name}${store.clan?.tag ? ` ${store.clan.tag}` : ''}`), 40, H - 16);
        doc.text(`Page ${i} of ${pages}`, W - 40, H - 16, { align: 'right' });
    }
}

/** A CSS colour (hex or rgb()) as [r, g, b], or null. */
function cssRgb(v) {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
    if (hex) return rgb(hex[1].length === 3 ? [...hex[1]].map(ch => ch + ch).join('') : hex[1]);
    const m = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(v);
    return m ? [+m[1], +m[2], +m[3]] : null;
}

/**
 * Landscape PDF with the clan header, a title, optional chart images and one or more tables.
 * tables: [{ title?, header, body }]
 */
export async function exportPdf(title, subtitle, tables, { charts = [] } = {}) {
    const [, badge] = await Promise.all([ensure('pdf'), clanBadge()]);
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setProperties({ title: pdfText(title), creator: 'Clan Stats' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    const bottom = H - 44;
    const room = (need) => { if (y + need > bottom) { doc.addPage(); y = TOP; } };

    let y = TOP + 4;
    doc.setTextColor(...rgb(THEME.text)); doc.setFont('helvetica', 'bold'); doc.setFontSize(20);
    doc.text(pdfText(title), 40, y);
    y += 16;
    if (subtitle) {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...rgb(THEME.muted));
        const sub = doc.splitTextToSize(pdfText(subtitle), W - 80);
        doc.text(sub, 40, y);
        y += 12 * sub.length;
    }
    y += 10;

    // Charts keep the site theme they were drawn in, so they sit on a panel of that theme's surface.
    const surface = cssRgb(cssVar('--surface')) || [255, 255, 255];
    for (const canvas of charts) {
        if (!canvas) continue;
        const img = canvas.toDataURL('image/png', 1);
        const w = W - 80, h = Math.min(200, (w - 24) * canvas.height / canvas.width);
        room(h + 24);
        doc.setFillColor(...surface); doc.setDrawColor(...rgb(THEME.line)); doc.setLineWidth(0.5);
        doc.roundedRect(40, y, w, h + 20, 6, 6, 'FD');
        const iw = h * canvas.width / canvas.height;
        doc.addImage(img, 'PNG', 40 + (w - iw) / 2, y + 10, iw, h);
        y += h + 34;
    }

    for (const t of tables) {
        if (t.title) {
            room(60);
            doc.setFillColor(...rgb(THEME.gold)); doc.rect(40, y - 9, 3, 12, 'F');
            doc.setTextColor(...rgb(THEME.text)); doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
            doc.text(pdfText(t.title), 49, y + 1);
            y += 8;
        }
        const numeric = numericCols(t.header, t.body);
        doc.autoTable({
            head: [t.header.map(pdfText)],
            body: t.body.map(r => r.map(pdfCell)),
            startY: y,
            margin: { left: 40, right: 40, top: TOP, bottom: 44 },
            styles: { fontSize: 8, cellPadding: 4, textColor: rgb(THEME.text), lineColor: rgb(THEME.line), lineWidth: { bottom: 0.5 } },
            headStyles: { fillColor: rgb(THEME.band2), textColor: 255, fontStyle: 'bold', lineColor: rgb(THEME.gold), lineWidth: { bottom: 1.5 } },
            alternateRowStyles: { fillColor: rgb(THEME.zebra) },
            didParseCell: (d) => { if (numeric[d.column.index]) d.cell.styles.halign = 'right'; }
        });
        y = doc.lastAutoTable.finalY + 26;
    }
    drawChrome(doc, badge, brand());
    doc.save(`${slug(title)}-${stamp()}.pdf`);
}

/** Wires [data-export] buttons in `root` to the given handlers, with a busy state. */
export function bindExports(root, { xlsx, pdf }) {
    root.querySelectorAll('[data-export]').forEach(btn => btn.addEventListener('click', async () => {
        const fn = btn.dataset.export === 'xlsx' ? xlsx : pdf;
        const label = btn.querySelector('span');
        const original = label.textContent;
        btn.disabled = true;
        label.textContent = 'Preparing…';
        try { await fn(); }
        catch (e) { console.error(e); alert(`Export failed: ${e.message}`); }
        finally { btn.disabled = false; label.textContent = original; }
    }));
}
