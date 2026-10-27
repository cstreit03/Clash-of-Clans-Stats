/**
 * Chart.js wrappers. Colors come from CSS tokens so charts follow the theme;
 * every chart created here is destroyed when the route changes.
 */

const live = new Set();

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function applyDefaults() {
    const C = window.Chart;
    C.defaults.font.family = "'Inter', system-ui, sans-serif";
    C.defaults.font.size = 12;
    C.defaults.color = cssVar('--muted');
    C.defaults.borderColor = cssVar('--chart-grid');
    C.defaults.maintainAspectRatio = false;
    C.defaults.animation = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 300 };
    C.defaults.plugins.legend.display = false;
    Object.assign(C.defaults.plugins.tooltip, {
        backgroundColor: cssVar('--surface-3'), borderColor: cssVar('--line-strong'), borderWidth: 1,
        titleColor: cssVar('--text'), bodyColor: cssVar('--text-2'), padding: 10, cornerRadius: 8, boxPadding: 4
    });
    C.defaults.interaction = { mode: 'index', intersect: false };
}

// Same file and SRI hash as the <script> in index.html (keep in sync with it and public/_headers).
const CHART_JS = ['https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js', 'sha384-bs/nf9FbdNouRbMiFcrcZfLXYPKiPaGVGplVbv7dLGECccEXDW+S3zjqSKR5ZEaD'];
let loading = null;

/**
 * Chart.js normally arrives with the page; if that download failed or is
 * still running (a flaky phone connection), fetch it again rather than
 * leaving charts blank until a refresh.
 */
function chartLib() {
    if (window.Chart) return Promise.resolve(window.Chart);
    loading ??= new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.integrity = CHART_JS[1];
        s.crossOrigin = 'anonymous';
        s.referrerPolicy = 'no-referrer';
        s.src = CHART_JS[0];
        s.onload = () => window.Chart ? resolve(window.Chart) : reject(new Error('Chart.js missing'));
        s.onerror = () => reject(new Error('Could not load Chart.js'));
        document.head.appendChild(s);
    }).catch(e => { loading = null; throw e; });
    return loading;
}

/** Draws a chart now, or as soon as Chart.js is available (skipped if the canvas left the page). */
export function chart(canvas, config) {
    if (!canvas) return;
    const draw = () => {
        if (!canvas.isConnected) return;
        applyDefaults();
        window.Chart.getChart(canvas)?.destroy();
        live.add(new window.Chart(canvas, config));
    };
    if (window.Chart) return draw();
    chartLib().then(draw).catch(e => {
        console.error(e);
        if (canvas.isConnected) canvas.replaceWith(Object.assign(document.createElement('p'), { className: 'note', textContent: 'The chart couldn’t load. Check your connection and reload the page.' }));
    });
}

export function destroyCharts() {
    for (const c of live) c.destroy();
    live.clear();
}

export function lineConfig(labels, data, { color = cssVar('--series-1'), label = '', yMin, yMax, yFormat, tooltipTitle } = {}) {
    return {
        type: 'line',
        data: { labels, datasets: [{ label, data, borderColor: color, borderWidth: 2, backgroundColor: color + '22', fill: true, tension: 0.25, pointRadius: data.length > 40 ? 0 : 3, pointHoverRadius: 5, pointBackgroundColor: color }] },
        options: {
            scales: {
                x: { grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0 } },
                y: { min: yMin, max: yMax, suggestedMin: yMin, ticks: { precision: 0, callback: yFormat } }
            },
            plugins: { tooltip: { callbacks: { title: tooltipTitle } } }
        }
    };
}
