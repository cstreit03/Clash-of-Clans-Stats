/**
 * Clan accounts: sign in, create an account, reset a forgotten password.
 * Routes: #/account (sign in, or your account when signed in),
 *         #/account/create, #/account/forgot
 *
 * Creating an account and resetting a password both start by proving you own
 * the player: tag + the in-game API token, checked by the Worker with Clash of
 * Clans (via the RoyaleAPI proxy). That returns a short-lived ticket used for the
 * second step. A ticket is used up by any answer about the email, so "email
 * already used" sends the user back to step 1.
 */
import { store, apiPost } from '../store.js';
import { esc, roleNames, icons } from '../util.js';

// Ticket flow state survives re-renders (theme toggle) but not a page reload.
let flow = null;      // { mode: 'create' | 'forgot', ticket, tag, name, role, hasAccount, expiresAt }
let flash = '';       // one-time success message on the account page

/**
 * Records the new signed-in user and tells the app shell (header, and the
 * current page when `rerender`) that it changed.
 */
export function sessionChanged(user, message = '', rerender = true) {
    store.session = user;
    flash = message;
    window.dispatchEvent(new CustomEvent('session-change', { detail: { rerender } }));
}

export async function signOut() {
    await apiPost('api/auth/logout');
    sessionChanged(null, location.hash.startsWith('#/account') ? 'You\'re signed out.' : '');
}

const roleLabel = (role) => role ? roleNames[role] || role : 'Not in the clan';

/** Profile badge; `roleUnconfirmed` means Clash of Clans couldn't be reached to check it. */
function roleBadge(s) {
    if (s.roleUnconfirmed) return `<span class="badge warn">${s.role ? `${esc(roleLabel(s.role))} (can't confirm right now)` : 'Can\'t check right now'}</span>`;
    return s.role ? `<span class="badge gold">${esc(roleLabel(s.role))}</span>` : '<span class="badge warn">Not in the clan</span>';
}

export function render(root, { mode }) {
    if (mode !== 'create' && mode !== 'forgot') mode = '';
    if (flow && (flow.mode !== mode || Date.now() > flow.expiresAt)) flow = null;

    if (!mode && store.session) return renderProfile(root);
    if (!mode) return renderSignIn(root);
    return flow ? renderStep2(root) : renderVerify(root, mode);
}

// ---------- Shared bits ----------

const page = (title, sub, body) => `
    <div class="auth">
        <div class="page-head"><div><h1 class="page-title" tabindex="-1">${title}</h1>${sub ? `<p class="page-sub">${sub}</p>` : ''}</div></div>
        ${body}
    </div>`;

const field = ({ name, label, type = 'text', autocomplete, hint = '', attrs = '' }) => `
    <div class="form-field">
        <label for="f-${name}">${label}</label>
        ${hint ? `<p class="field-hint" id="f-${name}-hint">${hint}</p>` : ''}
        <input class="input" id="f-${name}" name="${name}" type="${type}" autocomplete="${autocomplete}"
            ${hint ? `aria-describedby="f-${name}-hint"` : ''} required ${attrs}>
    </div>`;

const errorBox = '<div class="form-error" role="alert" aria-live="assertive" id="formError"></div>';

function showError(form, message, fieldName) {
    const box = form.querySelector('#formError');
    for (const el of form.querySelectorAll('[aria-invalid]')) {
        el.removeAttribute('aria-invalid');
        el.setAttribute('aria-describedby', (el.getAttribute('aria-describedby') || '').replace(/\s*formError/, '').trim());
        if (!el.getAttribute('aria-describedby')) el.removeAttribute('aria-describedby');
    }
    box.textContent = message || '';
    const input = fieldName && form.querySelector(`[name="${fieldName}"]`);
    if (input) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', `${input.getAttribute('aria-describedby') || ''} formError`.trim());
        input.focus();
    }
}

/** Wires a form: disables the button while `onSubmit(values)` runs, shows its error. */
function bindForm(root, onSubmit) {
    const form = root.querySelector('form');
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = form.querySelector('button[type="submit"]');
        const values = Object.fromEntries(new FormData(form));
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        try {
            const err = await onSubmit(values, form);
            if (err) showError(form, err.message, err.field);
        } finally {
            if (btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
        }
    });
    return form;
}

const switchLinks = (links) => `<p class="auth-links">${links.map(([href, text]) => `<a href="${href}">${text}</a>`).join('')}</p>`;

// ---------- Signed in ----------

function renderProfile(root) {
    const s = store.session;
    const msg = flash; flash = '';
    root.innerHTML = page('Your account', '', `
        ${msg ? `<p class="form-ok" role="status">${esc(msg)}</p>` : ''}
        <section class="card auth-card" aria-labelledby="acct-h">
            <h2 class="card-title" id="acct-h">${esc(s.name)}</h2>
            <dl class="auth-facts">
                <div><dt>Player tag</dt><dd>${esc(s.tag)}</dd></div>
                <div><dt>Clan role</dt><dd>${roleBadge(s)}</dd></div>
            </dl>
            <p class="note">Your role comes from the game. It's checked again whenever you do something that needs it, so a promotion or demotion applies within a few minutes.</p>
            <div class="auth-actions"><button type="button" class="btn" id="signOutBtn">Sign out</button></div>
        </section>`);
    root.querySelector('#signOutBtn').addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        await signOut();
    });
}

// ---------- Sign in ----------

function renderSignIn(root) {
    const msg = flash; flash = '';
    root.innerHTML = page('Sign in', 'Clan accounts are for members of the clan.', `
        ${msg ? `<p class="form-ok" role="status">${esc(msg)}</p>` : ''}
        <form class="card auth-card" novalidate>
            ${errorBox}
            ${field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'username', attrs: 'maxlength="254" autocapitalize="off" spellcheck="false" inputmode="email"' })}
            ${field({ name: 'password', label: 'Password', type: 'password', autocomplete: 'current-password', attrs: 'maxlength="256"' })}
            <div class="auth-actions"><button type="submit" class="btn btn-primary">Sign in</button></div>
            ${switchLinks([['#/account/forgot', 'Forgot password?'], ['#/account/create', 'Create an account']])}
        </form>`);
    bindForm(root, async ({ email, password }, form) => {
        if (!email.trim()) return { message: 'Enter your email.', field: 'email' };
        if (!password) return { message: 'Enter your password.', field: 'password' };
        const r = await apiPost('api/auth/login', { email, password });
        if (!r.ok) {
            form.querySelector('[name="password"]').value = '';
            return { message: r.data.error, field: r.status === 401 ? 'password' : undefined };
        }
        sessionChanged(r.data.user, `Signed in as ${r.data.user.name}.`);
        return null;
    });
}

// ---------- Step 1: prove you own the player ----------

const HOWTO = `
    <details class="howto" open>
        <summary>Where do I find my API token?</summary>
        <ol>
            <li>In Clash of Clans, open <b>Settings</b> (the gear).</li>
            <li>Tap <b>More Settings</b> and scroll down to <b>API Token</b>.</li>
            <li>Tap <b>Show</b>, then <b>Copy</b>, and paste it here.</li>
        </ol>
        <p class="note">The token changes every time it's used, so copy a fresh one if it doesn't work. It can't be used to log in to your game account. We only send it to Clash of Clans (through the RoyaleAPI proxy this site uses for all game data) to check that the player is yours, and never store it.</p>
    </details>`;

function renderVerify(root, mode) {
    const create = mode === 'create';
    root.innerHTML = page(create ? 'Create an account' : 'Reset your password',
        `Step 1 of 2: show that the player is yours.`, `
        <form class="card auth-card" novalidate>
            ${errorBox}
            ${HOWTO}
            ${field({ name: 'tag', label: 'Player tag', autocomplete: 'off', hint: 'Shown under your name on your profile, e.g. #2PQ8VLR0.', attrs: 'maxlength="16" autocapitalize="characters" spellcheck="false"' })}
            ${field({ name: 'token', label: 'API token', autocomplete: 'off', attrs: 'maxlength="64" autocapitalize="off" spellcheck="false"' })}
            <div class="auth-actions"><button type="submit" class="btn btn-primary">Verify</button></div>
            ${switchLinks([['#/account', 'Back to sign in']])}
        </form>`);
    bindForm(root, async ({ tag, token }, form) => {
        if (!tag.trim()) return { message: 'Enter your player tag.', field: 'tag' };
        if (!token.trim()) return { message: 'Paste your API token from the game.', field: 'token' };
        const r = await apiPost('api/auth/verify', { tag, token });
        form.querySelector('[name="token"]').value = '';
        if (!r.ok) return { message: r.data.error, field: r.data.field };
        flow = { mode, ...r.data, expiresAt: Date.now() + (r.data.expiresIn || 600) * 1000 - 15000 };
        delete flow.expiresIn;
        renderStep2(root);
        root.querySelector('h1').focus();
        return null;
    });
}

// ---------- Step 2: email + password, or new password ----------

function renderStep2(root) {
    const f = flow;
    const create = f.mode === 'create';
    const who = `<p class="form-ok" role="status">${icons.shield}<span>Verified: <b>${esc(f.name)}</b> · ${esc(f.tag)} · ${esc(roleLabel(f.role))}</span></p>`;
    const title = create ? 'Create an account' : 'Reset your password';

    // The player already has an account / has none: offer the other flow with the same ticket.
    if (create && f.hasAccount || !create && !f.hasAccount) {
        root.innerHTML = page(title, '', `
            ${who}
            <section class="card auth-card" aria-labelledby="exists-h">
                <h2 class="card-title" id="exists-h">${create ? 'This player already has an account' : 'This player has no account yet'}</h2>
                <p class="note">${create ? 'Each player can have one account. Sign in, or set a new password if you\'ve forgotten it.' : 'You can create one now.'}</p>
                <div class="auth-actions">
                    <button type="button" class="btn btn-primary" id="switchFlow">${create ? 'Set a new password' : 'Create an account'}</button>
                    ${create ? '<a class="btn" href="#/account">Sign in</a>' : ''}
                </div>
            </section>`);
        root.querySelector('#switchFlow').addEventListener('click', () => {
            flow = { ...f, mode: create ? 'forgot' : 'create' };
            location.hash = `#/account/${flow.mode}`;
        });
        return;
    }

    const pwHint = 'At least 10 characters. A few random words work well.';
    root.innerHTML = page(title, create ? 'Step 2 of 2: choose how you\'ll sign in.' : 'Step 2 of 2: choose a new password.', `
        ${who}
        <form class="card auth-card" novalidate>
            ${errorBox}
            ${create ? field({ name: 'email', label: 'Email', type: 'email', autocomplete: 'username', hint: 'Only used to sign in. We don\'t send emails.', attrs: 'maxlength="254" autocapitalize="off" spellcheck="false" inputmode="email"' }) : ''}
            ${field({ name: 'password', label: create ? 'Password' : 'New password', type: 'password', autocomplete: 'new-password', hint: pwHint, attrs: 'minlength="10" maxlength="256"' })}
            ${field({ name: 'confirm', label: 'Repeat password', type: 'password', autocomplete: 'new-password', attrs: 'minlength="10" maxlength="256"' })}
            ${create ? '' : '<p class="note">This signs you out on every other device.</p>'}
            <div class="auth-actions"><button type="submit" class="btn btn-primary">${create ? 'Create account' : 'Set new password'}</button></div>
            ${switchLinks([['#/account', 'Cancel']])}
        </form>`);
    bindForm(root, async ({ email = '', password, confirm }) => {
        if (create && !email.trim()) return { message: 'Enter your email.', field: 'email' };
        if ([...password].length < 10) return { message: 'Use at least 10 characters.', field: 'password' };
        if (password !== confirm) return { message: 'The passwords don\'t match.', field: 'confirm' };
        const r = create
            ? await apiPost('api/auth/register', { ticket: f.ticket, email, password })
            : await apiPost('api/auth/reset', { ticket: f.ticket, password });
        if (!r.ok) {
            // The ticket is used up (expired, or the email was taken): prove the player again.
            if (r.data.code === 'ticket' || r.data.code === 'reverify') {
                flow = null;
                renderVerify(root, f.mode);
                showError(root.querySelector('form'), r.data.error);
                return null;
            }
            return { message: r.data.error, field: r.data.field };
        }
        flow = null;
        sessionChanged(r.data.user, create ? 'Your account is ready. You\'re signed in.' : 'Password changed. You\'re signed in.', false);
        location.hash = '#/account';
        return null;
    });
}
