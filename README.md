# CoC Clan Stats Dashboard

A dashboard for tracking a Clash of Clans clan: wars with live win/draw/loss predictions, Clan War League with a member scorecard, raid weekends, roster history and exportable reports. Works on phones and desktops, in light and dark mode.

It runs entirely on Cloudflare's free tier. A Worker serves the dashboard, pulls fresh data from the Clash of Clans API every hour (every 5 minutes around the end of a war), and stores the history in a D1 (SQLite) database. There are no GitHub Actions and no data committed to the repo.

Live example: https://clash.kenaz.dev

![Overview](demo-images/overview.png)

## Features

### <img src="demo-images/icons/overview.svg" width="20" height="20" alt=""> Overview
Headline numbers (members and 30-day change, recent form, all-time wins, capital gold), the current war with its prediction, recent results, the membership trend and the clan profile.

### <img src="demo-images/icons/wars.svg" width="20" height="20" alt=""> Wars
The current war sits on top: preparation or battle day, a countdown, and the **predicted chance of a win, draw or loss**. Below it is the full war history (tracked wars plus the clan's public war log), filterable by result, war type and opponent. Results only appear once a war has ended.

![Wars](demo-images/wars.png)

Each tracked war opens a breakdown: scoreboard, prediction (with how it was calculated), averages, three-stars, attacks left or missed, bases to clean up, and the line-up three ways: **our attacks**, **their attacks**, and **base-by-base matchups**. Export any war to Excel or PDF.

![War detail](demo-images/war-detail.png)

#### War plan
Regular wars (two attacks each) have a **war plan** on the war page, shared inside the clan. Plans are **private to clan members**: you need to be signed in (see [Clan accounts](#accounts-security-model)) with a player who is in the clan right now to see them (everyone else sees "Sign in as a clan member to see war plans"; the rest of the war page stays public). By default it's **mirror**: everyone's target is the enemy base at their own map position. Leaders and Co-Leaders (signed in) can:
- mark members who are **opted out** of the war, and pick who takes their base (a member can end up with more than one), or press **Shift targets** to move everyone below them up one, with the leftover bottom bases going to the bottom members
- switch to **custom** and set the attacker for every enemy base
- set the rules: how many hours before the end a base opens to anyone (8 by default), and whether clean-up is limited to second attacks; **Use these rules by default** saves them for wars that haven't ended and have no plan of their own

The rules checked: your first attack goes on your own base; once 8 hours or less are left, anyone may hit a base its assigned attacker hasn't attacked; a base its attacker hit without three stars may be cleaned up with a second attack; anything else is a violation. **Check violations** opens the report below for that war.

The card shows who saved the plan and when. If two people edit at once, the second save is refused ("Someone else saved this plan") and offers to load the latest version, so nobody overwrites a plan they haven't seen. Once a war has ended its plan is part of the record: only the **Leader** can still change it, and a war that ended without a saved plan keeps the default rules it was played under, so changing the defaults later doesn't rewrite past violation reports.

#### How the prediction works
Every remaining attack is simulated 2,000 times (1,200 for wars bigger than 30 v 30):
- **Attacker skill.** Our clan's level comes from its war log. Each member is then adjusted up or down from that level by their own tracked attacks, allowing for the Town Halls they hit. The opponent's level comes from **their public war log**, which the Worker fetches when a war starts. If their log is private, it comes from how our recent opponents performed against us (a private log hides losses, so a win count alone isn't used).
- **Town Hall gap.** Attacking up is penalised and capped; attacking down helps a little.
- **Attack usage.** How often each side actually uses its attacks.
- **Form.** Every run draws each clan's level from its recent wars, so good and bad days, perfect clears that end in draws, and upsets happen as often as they really do.

**It adapts as the war goes on.** Each clan's form is re-weighted by how well it explains the attacks already made, each attacker's skill moves toward how they're doing, and attacks not made yet count for less as battle day runs out. The Worker records how far the war has got every hour, so the model also learns when your wars' attacks usually happen.

**It learns across wars.** Before each prediction, the model replays its own pre-war predictions for up to 20 earlier tracked wars and compares them with the results. If it keeps over- or under-rating us, or a kind of opponent (public vs. private war log), it corrects for that, weighted toward recent wars and cautiously while there are only a few.

**The pre-war prediction stays visible.** During battle day the current war shows the live chances and the ones from before battle. The war page charts the chances attack by attack, and once a war ends it shows what was predicted against the result. The Wars page has a **prediction track record** for recent tracked wars, with an accuracy score.

Stars already on the board are kept; only the remaining attacks are simulated. Pre-war predictions are recalculated from what was known before the war started (earlier wars and the opponent's profile), so they show what the current model would have said then.

### <img src="demo-images/icons/cwl.svg" width="20" height="20" alt=""> CWL
Clan War League is captured every hour during league week:
- **Standings & rounds:** group table (with the +10 star war-win bonus, W-L-D, destruction) and our result in each round
- **Member scorecard:** a spreadsheet of every lineup slot per round (target, Town Hall gap, stars, destruction, missed attacks, stars conceded), scored with **rules you set** (points per star, per % destruction, three-star bonus, attacking up, missed attack, defense)

The scorecard's **Excel export keeps the scoring live**: the weights sit on a *Scoring* sheet, every attack's score is a formula, and the summary uses `SUMIFS`, so you can keep adjusting the rules in Excel.

The API only exposes the current season's group, so CWL history starts from the first league after deployment.

![CWL standings](demo-images/cwl.png)

![CWL scorecard](demo-images/cwl-scorecard.png)

### <img src="demo-images/icons/reports.svg" width="20" height="20" alt=""> Reports
Pick a report, view it, export it to **Excel or PDF**:

| Report | What's in it |
|---|---|
| Member war performance | Attacks used/missed, usage %, stars, avg stars, 3-star rate, avg destruction, TH targeted, stars conceded. Filter by time range, war type, current/former members |
| Clan war statistics | Record and win rate, star rate, wins/losses/draws by month, stars won per war, every war result |
| War plan violations | Every attack of one war (or the last 5, 10 or all tracked regular wars) checked against its war plan: on target, allowed (open base or clean-up), violation or can't tell, plus missed attacks and opted-out members who attacked anyway. Per-member summary and the reason for each verdict. Wars without a saved plan use mirror with nobody opted out. Clan members only (signed in) |
| CWL scorecard | The scorecard above, for any recorded season |
| Membership | Members per day, weekly joins/departures, roster change log, tenure |
| Donations | Donated, received, net and ratio for any snapshot date |
| Inactive members | Current members who missed war attacks, donated few troops or received few troops over a time range, one table per signal, with adjustable thresholds; donations are summed across season resets and counted only since a member joined. Filter by war type |
| Raid Weekends | Capital gold per weekend and a player-by-weekend gold sheet |
| Roster composition | Town Hall levels, roles and leagues |

![Reports](demo-images/reports.png)

![Clan war statistics](demo-images/report-war-stats.png)

### <img src="demo-images/icons/members.svg" width="20" height="20" alt=""> Members & player profiles
Search, filter by role, sort, and look at the roster on any past date. Each player has a profile: tenure, war attacks and misses, average stars, capital gold, donations over time and every war attack, also exportable.

![Player profile](demo-images/player.png)

### <img src="demo-images/icons/raids.svg" width="20" height="20" alt=""> Raids
Per-weekend player summary (attacks, capital gold, stars, damage), our raids on other capitals, and defenses.

![Raids](demo-images/raids.png)

### <img src="demo-images/icons/mobile.svg" width="20" height="20" alt=""> Mobile, light/dark and accessibility
- Bottom tab bar on phones, top navigation on desktop
- Light and dark themes: follows the device, with a toggle in the header
- Built for keyboard and screen readers: skip link, landmarks, labelled controls and charts, sortable tables announced with `aria-sort`, visible focus, and reduced-motion support. Every page passes an automated WCAG 2.1 AA audit (axe-core) in both themes, at phone and desktop widths

<p>
<img src="demo-images/mobile.png" alt="Mobile, dark" width="280">
<img src="demo-images/mobile-light.png" alt="Mobile, light" width="280">
</p>

![Light mode](demo-images/light.png)

### <img src="demo-images/icons/account.svg" width="20" height="20" alt=""> Clan accounts
Members sign in with **Discord** (**Sign in** in the header) so Leaders and Co-Leaders can do things only they should be able to. There are no passwords and no emails. Nobody hands out roles: the role always comes from the game.

1. **Sign in with Discord.** You approve on Discord's page and come back. The site only asks Discord for your user id and name (the `identify` scope).
2. **The first time: link your player.** Enter your player tag and your in-game **API token** (in Clash of Clans: *Settings > More Settings > API Token > Show > Copy*). The Worker checks it with Clash of Clans' official `verifytoken` endpoint (through the same RoyaleAPI proxy it uses for all game data) and confirms the player is in the clan right now. Any clan member can link; only players on the clan's latest hourly roster can try, so a new member may need to wait for the next hourly update.

After that, signing in is one trip to Discord. Each Discord account links one player and each player one Discord account; linking a player that is linked to another Discord account moves it (the API token proves the player is yours) and signs the other account out. The account page has **Sign out**, **Sign out everywhere** and **Unlink Discord**.

Sign-in needs a small Discord application: see [Setup, step 3](#3-sign-in-with-discord-optional). See [Accounts: security model](#accounts-security-model) for the details.

## How it works

```
Cloudflare Worker (worker/)
 ├─ Cron trigger, 5 min  ─► Clash of Clans API (via RoyaleAPI proxy) ─► D1 database
 ├─ /api/*                ─► JSON from D1 for the dashboard
 └─ everything else       ─► static dashboard (public/)
```

Each hourly run stores:
- the clan profile and roster (one snapshot per day, so membership and donations can be charted over time)
- the current war, plus the opponent's clan profile and public war-log summary (for the prediction)
- the CWL group and all of its wars
- the latest raid weekends
- the public war log, which is also used to finalise wars whose last snapshot was taken before they ended

**Around war deadlines** the cron runs every 5 minutes. On the hour it does the full collection above; the other runs check the database (no API calls) and only refresh our wars when one is in its last 30 minutes, the 15 minutes after it ends, or the 10 minutes before its bases open to anyone under the war plan's hours-left rule. The API only shows a finished war until the clan starts its next search, so this is what captures the final attacks. CWL wars and raid weekends stay available after they end, so they don't need it.

The API gives each attack an order but no time, so the hourly runs during battle day also record how many attacks had been made by then. The violations report uses this to tell whether an attack came before or after a base opened to anyone; when the hour can't settle it (or a war was tracked before this was recorded) the attack shows as **can't tell** rather than a guess.

The dashboard's data comes only from the scheduled job; the reload buttons just re-read the latest collected data. The only other calls to the Clash of Clans API are for [clan accounts](#accounts-security-model): checking a player's API token when a Discord account is linked, and looking up a signed-in player's current role (cached for 5 minutes). Discord is only called while someone signs in.

Setup is zero-config on the database side: `wrangler deploy` creates the D1 database, and the Worker creates its tables on first use. On a brand-new deployment the Worker also runs a first collection as soon as the site is opened, retrying every 5 minutes until it succeeds, so you don't have to wait for the top of the hour. Collections never overlap: each run takes a lease in the database first (a run that dies frees it after 10 minutes).

**Staying inside the free tier.** Page loads are cheap on purpose (D1 allows 5 million rows read a day, and a request gets 10 ms of CPU):
- the public data endpoints are cached at Cloudflare's edge until the next collection, so repeat visits don't touch the database at all (the cache key is the URL plus the time of the last collection; nothing that depends on who is signed in is cached)
- membership history (joins, departures, join dates) is worked out once per collection and stored ready to serve, instead of being recomputed from every daily roster on each request
- wars are sent as stored, without decoding and re-encoding them; for other clans' CWL wars only the scores are kept
- donation history covers at most the last 400 days per request

## Setup

Requires a free Cloudflare account. Node 18+ if deploying from your own machine.

### 1. Clash of Clans API key
Create a key at [developer.clashofclans.com](https://developer.clashofclans.com) with the IP **45.79.218.79** allowed. That's the [RoyaleAPI proxy](https://docs.royaleapi.com/proxy.html); Cloudflare Workers don't have a fixed IP, so the proxy is what makes the key work.

### 2. Configure
In `wrangler.toml`, set:
- `name`: the name of your Cloudflare Worker
- `CLAN_TAG`: your clan tag, including the `#`

### 3. Sign in with Discord (optional)
Without this the site works, but the account page says "Sign-in isn't set up yet" (and war plans stay hidden). No bot and no privileged intents are needed.
1. Open [discord.com/developers/applications](https://discord.com/developers/applications) > **New Application**, give it a name members will recognise (it's shown on Discord's sign-in page).
2. **OAuth2 > Redirects > Add Redirect**: `https://<your domain>/api/auth/discord/callback` (exactly; e.g. `https://clash.example.com/api/auth/discord/callback`). Add `http://localhost:8787/api/auth/discord/callback` too if you want to sign in locally. **Save Changes**.
3. On the same page copy the **Client ID**, and **Reset Secret** to get the **Client Secret** (it's shown once).
4. Give the Worker three settings, as secrets (step 4 shows where), never in `wrangler.toml` or the repo:
   - `DISCORD_CLIENT_ID`: the Client ID. It isn't really secret (it's in the Discord sign-in URL everyone sees), but keeping it out of the repo means a fork doesn't sign in to your app.
   - `DISCORD_CLIENT_SECRET`: the Client Secret.
   - `SITE_ORIGIN`: your site's address, e.g. `https://clash.example.com` (no trailing slash). The Worker builds the redirect from it (`SITE_ORIGIN` + `/api/auth/discord/callback`) and never from the request's `Host`, so it must match the redirect added in step 2 exactly. It isn't secret, so a *Text* variable works as well. (`DISCORD_REDIRECT_URI` can be set instead to give the full redirect URL.)

If any of the three is missing (or the redirect isn't `https`, except on `localhost`), sign-in is shown as not set up and `/api/auth/discord/*` answers `503`. If you open the site on another address (say `*.workers.dev` while `SITE_ORIGIN` is your custom domain), *Sign in* first moves you to `SITE_ORIGIN`.

### 4. Deploy

**Option A: from GitHub (auto-deploys on every push)**
1. Cloudflare dashboard > **Workers & Pages > Create > Import a repository** > pick this repo. Keep the deploy command `npx wrangler deploy`.
2. Add the API token as a **runtime** secret: open the Worker > **Settings > Variables and Secrets > Add** > Type **Secret**, name `COC_API_TOKEN`, paste the token, **Deploy**. Add `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `SITE_ORIGIN` the same way (step 3). `keep_vars = true` in `wrangler.toml` keeps them across deploys.

> [!WARNING]
> Don't use the **Variables and secrets** box inside **Settings > Build**. Those are only available while building; the running Worker can't see them, and the site will report "COC_API_TOKEN secret is not set".

**Option B: from your machine**
```bash
npm install
npx wrangler login
npx wrangler secret put COC_API_TOKEN    # paste the token when prompted
npx wrangler secret put DISCORD_CLIENT_ID       # optional: Sign in with Discord (step 3)
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put SITE_ORIGIN             # e.g. https://clash.example.com
npm run deploy
```

### 5. Custom domain (optional)
Open the Worker > **Settings > Domains & Routes > Add > Custom domain** (e.g. `clash.example.com`). The domain's DNS must be on Cloudflare. The API's edge cache needs a custom domain (Cloudflare's Cache API has no effect on `workers.dev`), so use one if the site gets a lot of visits.

### Checking it works
Open the site. The header shows when data was last collected, and turns red with **Update failed** if collection is failing; hover over it (or open `/api/status`) to see the error. `/api/status` only gives a short reason (for API errors, the status code and the Clash of Clans `reason`, such as `CoC API 403 (accessDenied.invalidIp)`); the full message is in the Worker's logs:

| Error | Fix |
|---|---|
| `COC_API_TOKEN secret is not set` | Add the secret under **Settings > Variables and Secrets** (not Build) |
| `accessDenied` / `accessDenied.invalidIp` | Allow IP `45.79.218.79` on your API key, or check the token |
| `clan not found` | Check `CLAN_TAG` in `wrangler.toml` |

To change how often data is collected, edit `crons` in `wrangler.toml` (the full collection runs on the hour; the deadline windows are in `warDeadlineSoon` in `worker/collect.js`).

## Local development
```bash
cp .dev.vars.example .dev.vars             # add your token
npm install
npm run dev                                # http://localhost:8787
curl "http://localhost:8787/__scheduled"   # run the hourly job once
```

Sign-in works locally too: set `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `SITE_ORIGIN=http://localhost:8787` in `.dev.vars` and add `http://localhost:8787/api/auth/discord/callback` as a redirect in the Discord application. Browsers treat `localhost` as secure, so the `Secure` cookies are accepted over plain `http://localhost`. Use `localhost` rather than a LAN IP.

## Accounts: security model
Accounts need the three Discord settings from [Setup, step 3](#3-sign-in-with-discord-optional) and otherwise the same `COC_API_TOKEN` and `CLAN_TAG`. The Worker creates its tables itself. Nothing secret is in the repo, and no passwords or emails exist anywhere: sessions, sign-in states and link tickets are random values stored only as SHA-256 hashes (a pending sign-in also keeps its PKCE verifier for at most 10 minutes), so no signing key is needed.

**Who proves what.**
- **Discord proves the Discord account.** Signing in is Discord's OAuth2 authorization code flow with PKCE (`S256`), asking only for the `identify` scope. Discord's access token is used once, to read the user id and name from `/users/@me`, and then dropped: it is never stored or logged (no refresh token is kept either).
- **The in-game API token proves the player, once**, when a Discord account is linked to it. The token is sent to the Worker once and forwarded, through the proxy, to Clash of Clans (`POST /players/{tag}/verifytoken`). It is never stored or logged, and the game changes it after each use.
- **The game decides the role**, live, on every check (below). A link only says *who* you are.

**Who is trusted.** Discord is trusted to tell us which Discord account signed in. Every Clash of Clans call, including the token check, goes through the [RoyaleAPI proxy](https://docs.royaleapi.com/proxy.html) set in `COC_API_BASE`, because Cloudflare Workers have no fixed IP for the API key's allow-list. The proxy is a **trusted third party**: it sees our API key, the player's one-time in-game token, and every answer, and a malicious or compromised proxy could claim any token is valid (and so let someone link any clan member's player, including a Leader's). Point `COC_API_BASE` at a proxy you run yourself if that trust isn't acceptable. Cloudflare and Clash of Clans are trusted the same way.

**Signing in.** *Sign in with Discord* is a link to `GET /api/auth/discord/start`, which creates a random `state` and a random PKCE verifier, stores the state's SHA-256 with the verifier and the page to return to (10 minutes), puts the state in a `__Host-oauth` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`, 10 minutes; *Lax* because Discord sends the browser back with a top-level navigation from discord.com) and redirects to Discord with the `S256` challenge. Discord redirects to `GET /api/auth/discord/callback`, which:
- requires the `state` in the URL to equal the browser's cookie (compared in constant time), to exist and to be unexpired, and deletes it before anything else (single use: of parallel replays only one gets through). A missing, forged, expired or reused state answers `400`, without calling Discord. So another site can't finish a sign-in in your browser with *its* Discord account (login CSRF), and a leaked callback URL is useless;
- exchanges the code with the stored verifier and the configured redirect (Discord rejects a code that was issued for a different challenge), with 8-second timeouts on both Discord calls;
- if the Discord account is linked to a player: creates a session and goes back to the page you started from. Only a hash route of this site (`#/...`, checked against a strict pattern, otherwise `#/account`) can be the target, so there is no open redirect;
- if it isn't linked: ends any session in this browser and gives a **link ticket** (`__Host-link` cookie, `SameSite=Strict`, 10 minutes, stored hashed, one per Discord account), then shows *Link your player*.

The start and callback are plain `GET` navigations, so the usual CSRF header check can't apply to them; they are safe without it: *start* only creates a pending state and redirects to Discord (another site sending you there just shows Discord's page, and if you had approved the app before you'd be signed in as yourself), and the callback needs the state from your own cookie and a code that only works with the verifier that never left the Worker. Failures answer with a fixed, static page (the right status code and a link back to the account page with a fixed reason code); nothing from the URL is ever echoed, and the pages are sent with `Referrer-Policy: no-referrer`. Discord's `error=access_denied` (you cancelled) just goes back to the account page.

**Linking a player** (`POST /api/auth/link` with the link ticket). The Worker first checks (locally, with no API call) that the tag is on the latest hourly roster, then reserves the rate limits, then looks the player up **live** and requires them to be in `CLAN_TAG`; if that lookup fails, linking stops with `503` before the token is sent, so the token isn't used up. Then the token is checked. A wrong token leaves the ticket usable (copy a fresh token and try again); the ticket is used up only by a successful link. Then, in one transaction, the player's previous link (if any) and all its sessions are removed and the new link is stored:
- **One player per Discord account.** A Discord account that is already linked can't link a second player (`409`): unlink first.
- **One Discord account per player.** If the player was linked to another Discord account, the link **moves** to the new one: the in-game token just proved the player is theirs. The old Discord account's sessions end at once, and the answer says the link was moved. Whoever lost the link can only get it back with that player's in-game token.

**Sessions** are 32 random bytes in a `__Host-session` cookie (`HttpOnly; Secure; SameSite=Strict; Path=/`, no `Domain`), so page scripts can't read it and other sites can't send it. Only its SHA-256 is stored. They expire after 30 days without use (at most 90 days in total). Each link has a random id and every session belongs to it, so **unlinking, re-linking or a moved link ends every session of the old link**, even one being created at that moment. *Sign out* deletes this session, *Sign out everywhere* all sessions of your account (the link stays; one trip to Discord signs you in again), and *Unlink Discord* removes the link and all its sessions (to come back you link a player again with a fresh API token). An account keeps at most its 10 newest sessions. Signing in again replaces the session the browser sent.

**Roles are always current.** A session only says *who* you are, never what you may do. Every check looks up the player's role right now: live from the Clash of Clans API (a successful answer is reused for at most 5 minutes), and the hourly roster snapshot clears that cache for anyone whose role changed. Someone who is demoted or leaves the clan loses access within 5 minutes, and immediately once the hourly job has seen it. If the live lookup fails (error or no answer within 8 seconds), **Leader and Co-Leader access fails closed**: `requireRole` answers `503 Can't confirm your role with Clash of Clans right now` and never takes a privileged role from older data. Only non-privileged roles (Elder, Member) may then come from the roster snapshot, if it is less than 2 days old. A failed lookup is remembered for 60 seconds, so an outage doesn't mean one API call per request.

**Cross-site requests.** Every state-changing request (link, sign out, sign out everywhere, unlink, saving war plans) must come from the site's own origin (`Origin` header) and carry `X-Requested-With: fetch`, which a form on another site can't send. Everything else is `GET`-only.

**Limits.** Counters live in D1 per 15-minute window, keyed by IP (`CF-Connecting-IP`; IPv6 by its /64, since one subscriber normally has a whole /64), hashed so no raw IPs are kept. Each player check is **reserved before** Clash of Clans is called, with one atomic `UPSERT` on a counter row, so a burst of parallel requests can't get past a limit. Sign-in starts are limited by counting *pending* sign-ins in the same statement that stores a new one. A refused attempt writes nothing.

| What | Limit | Over the limit |
|---|---|---|
| Player checks when linking (each calls Clash of Clans) | 10 per IP per 15 minutes | `429` |
| Player checks, whole site (protects the API key) | 60 per 15 minutes | `503` "Try again shortly" |
| Pending Discord sign-ins (started, not finished, under 10 minutes old) | 10 per IP | `429` |
| Pending Discord sign-ins, whole site | 40 | `503` |

Over-limit answers carry `Retry-After` (sign-in pages send you back to the account page with a message). There is no per-player limit on token checks: a wrong token can't be guessed (the game makes a new random one after each use), so other people's junk tokens can never block the right one. A completed or cancelled sign-in frees its slot.

The site-wide budgets are deliberate: they keep a flood of requests (from any number of IPs) from using up the CoC API key's quota, Discord's rate limits, or D1's free 100,000 writes per day, which the hourly collection needs (it uses about 5,000). A sign-in start costs one D1 write, and Discord is only called for a state this Worker issued, so the worst case is about 5,800 sign-in starts a day (one write each) and 5,800 player checks (two counter writes each), roughly 17,000 writes plus deleting them. The trade-off is that such a flood can make *new* sign-ins answer `503` until it stops; existing sessions keep working. Signed-in page views cost no extra writes except a session refresh at most once an hour and the cached role check.

**What the site reveals.** Whether a player is linked is never shown to anyone who hasn't just proven ownership of that player with its in-game token. The account page shows your own Discord user name.

**Upgrading from the email + password version.** The Worker drops the old `users`, `sessions` and `verify_tickets` tables on its first run (no emails or password hashes are kept) and creates `discord_links`, `auth_sessions`, `oauth_states` and `link_tickets`; the new names are never the old ones, so this can't touch new data. Everyone signs in again with Discord and links their player once. Old rate-limit counters expire with the hourly cleanup.

**Known limitations.** Rate-limit windows are fixed 15-minute blocks, so up to twice a limit can be used across a window boundary. Discord's access token isn't revoked after use (it expires on Discord's side; revoking would be another call per sign-in). Someone with your Discord account can sign in as your player until you unlink it, or until you link the player to another Discord account with a fresh in-game token, which ends their sessions.

**Headers and hardening.** Everything under `/api/auth/` is sent with `Cache-Control: no-store`, and all API responses carry `nosniff`, `frame-ancestors 'none'`, a deny-all CSP, `Referrer-Policy`, `Permissions-Policy` and HSTS. Static files get theirs from [`public/_headers`](public/_headers): a CSP that allows scripts only from the site and the exact Chart.js / Excel / PDF files on cdnjs (no inline scripts), plus the same framing, sniffing and referrer protections. Discord needs no CSP exception: the site only *navigates* to it (via the Worker's redirect), it never loads anything from it. If you change a CDN script URL in `index.html` or `js/export.js`, update `_headers` too. Request bodies are limited to 4 KB of JSON, all D1 queries use bound parameters, every Clash of Clans and Discord request times out after 8 seconds, and expired sessions, sign-in states, link tickets, rate-limit counters and cached roles are deleted by the hourly job.

**Using it in new endpoints.** `worker/auth.js` exports:
- `requireRole(req, env, roles)`: resolves `{ tag, name, role }` when the request is signed in and the user's *current* role is one of `roles` (`'leader'`, `'coLeader'`, `'admin'` (Elder), `'member'`); otherwise throws an `Error` with `.status` 401 (not signed in), 403 (role not allowed) or 503 (role can't be confirmed right now; it has `.retryAfter`). For non-GET requests it also enforces the CSRF rules above. Pass any `.status` through to the client.
- `getSession(req, env)`: `{ tag, name, role }` or `null` (`role` is `null` when the player is no longer in the clan; the session stays, so the account page can still offer *Unlink*). When Clash of Clans can't be reached it adds `roleUnconfirmed: true`, and `role` is then at most a non-privileged role. Use it for display; authorise with `requireRole`.

Front-end code sends state-changing requests with `apiPost()` from `public/js/store.js`, which adds the cookie and the required header.

## API
| Endpoint | Returns |
|---|---|
| `GET /api/clan` | Latest clan profile with roster |
| `GET /api/members?date=YYYY-MM-DD` | Roster on a given day |
| `GET /api/members/dates` | Days with roster snapshots |
| `GET /api/wars` | Every tracked war of ours (regular + CWL) |
| `GET /api/cwl` | CWL seasons: the group and the other clans' wars (scores only, for the standings). Our own CWL wars are in `/api/wars` (`kind: "cwl"`, same `season`) |
| `GET /api/raids` | Raid Weekends |
| `GET /api/history` | Daily clan counters, joins/leaves, join dates, war log (built by each collection) |
| `GET /api/players/:tag` | One member's daily history |
| `GET /api/donations?from=YYYY-MM-DD` | Every member's daily donated/received counters from that day on. At most the last 400 days: an earlier or missing `from` is moved up, and the response's `from` says which day it starts on |
| `GET /api/status` | The last collection: start/finish times and each step's `ok` or `error: <short reason>` |
| `GET /api/war-plans` | All saved war plans by war id, plus the clan's default rules. Signed-in clan members only (`401` signed out, `403` not in the clan) |
| `GET /api/war-plans/:id` | One war's plan (`null` if none is saved) and the default rules. Signed-in clan members only |
| `PUT /api/war-plans/:id` | Save a regular war's plan: `{ strategy: "mirror" \| "custom", optedOut: [tag], assignments: { memberTag: [enemyTag] }, rules: { openHoursLeft, cleanupSecondAttackOnly }, expectedUpdatedAt }`. Signed-in Leaders and Co-Leaders only, and only the Leader once the war has ended; every tag must be in that war, each enemy base can be assigned once. `expectedUpdatedAt` is the `updatedAt` of the plan you loaded (`null` if there was none); if someone saved since, the answer is `409`. Returns the plan with `updatedAt` and `updatedBy: { tag, name }` |
| `PUT /api/war-plans/defaults` | Save the default rules: `{ rules: { ... } }`. Leaders and Co-Leaders only. Wars that have already ended keep the rules they had |
| `GET /api/auth/me` | `{ user: { tag, name, role }, discordUsername, signIn }` for the signed-in user (current role), or `{ user: null, signIn, link? }`: `signIn` is `false` when Discord sign-in isn't set up; `link: { discordUsername, expiresIn }` while a Discord sign-in waits for a player to be linked. Never cached |
| `GET /api/auth/discord/start?return=#/route` | Browser navigation: `302` to Discord (state + PKCE, `identify` scope). `503` page when sign-in isn't set up, `429`/`503` page over the limits |
| `GET /api/auth/discord/callback` | Discord's redirect target: signs in (`302` back to the `return` route), or starts the link step (`302` to `#/account`). `400` page for a bad, expired or reused state |
| `POST /api/auth/link` | `{ tag, token }` (in-game API token), with the link ticket from the callback → links the player and signs in: `201 { user, discordUsername, moved, returnTo }` |
| `POST /api/auth/logout` | Ends this session (or cancels a pending link) |
| `POST /api/auth/logout-all` | Ends every session of this account |
| `POST /api/auth/unlink` | Removes the Discord link of this player and ends all its sessions |

`POST` and `PUT` requests need `Content-Type: application/json`, `X-Requested-With: fetch` and a same-origin `Origin` header. Bodies are limited to 4 KB for the account endpoints and 16 KB for war plans. Errors are `{ error, field?, code? }` with a 4xx status, or `502`/`503` when Clash of Clans can't be reached or a site-wide limit is reached (with `Retry-After`); unexpected failures are a plain `500 { "error": "Something went wrong." }` (details only in the Worker's logs). War-plan responses are `Cache-Control: private, no-store`; the public data endpoints are cached for a minute in the browser and at the edge until the next collection.

## Project layout
```
public/       Static dashboard (HTML, CSS, JS modules; no build step)
  js/views/   One module per page
  js/predict.js  War outcome simulation
  _headers    Security headers for the static files
  privacy.html, terms.html  Privacy Policy and Terms of Service (/privacy, /terms)
worker/       Cloudflare Worker: API, scheduled collector, D1 schema
  auth.js     Clan accounts: Sign in with Discord, player linking, sessions, current-role checks
wrangler.toml Worker name, clan tag, cron schedule, D1 binding
```
