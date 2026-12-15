/**
 * More (phones): the sections that don't fit in the bottom bar.
 */
import { icons } from '../util.js';

const LINKS = [
    { path: 'performance', label: 'Performance', icon: icons.activity },
    { path: 'raids', label: 'Raid Weekends', icon: icons.raids },
    { path: 'games', label: 'Clan Games', icon: icons.games },
    { path: 'reports', label: 'Reports', icon: icons.reports },
    { path: 'rules', label: 'Clan rules', icon: icons.rules },
    { path: 'blacklist', label: 'Blacklist', icon: icons.ban },
    { path: 'account', label: 'Your account', icon: icons.user }
];

export function render(root) {
    root.innerHTML = `
        <div class="page-head"><h1 class="page-title" tabindex="-1">More</h1></div>
        <nav class="card more-list" aria-label="More sections">
            ${LINKS.map(l => `<a href="#/${l.path}">${l.icon}<span>${l.label}</span></a>`).join('')}
        </nav>`;
}
