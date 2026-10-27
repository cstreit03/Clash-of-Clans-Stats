// Applies the saved theme before first paint to avoid a flash. A classic
// (blocking) script in <head>, kept out of index.html so the CSP needs no 'unsafe-inline'.
try { const t = JSON.parse(localStorage.getItem('cocstats:theme')); if (t) document.documentElement.dataset.theme = t; } catch (e) { /* storage unavailable */ }
