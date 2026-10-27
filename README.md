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
Members can create an account (**Sign in** in the header) so Leaders and Co-Leaders can do things only they should be able to. Nobody hands out roles: the role always comes from the game.

1. **Prove the player is yours.** Enter your player tag and your in-game **API token** (in Clash of Clans: *Settings > More Settings > API Token > Show > Copy*). The Worker checks it with Clash of Clans' official `verifytoken` endpoint (through the same RoyaleAPI proxy it uses for all game data) and confirms the player is in the clan right now. Only players on the clan's latest hourly roster can try, so a new member may need to wait for the next hourly update.
2. **Choose an email and password.** The email is only the sign-in name; no emails are ever sent (and none are confirmed, see [known limitations](#accounts-security-model)).

Forgot your password? Prove the player is yours again with a fresh API token and set a new one. Each player can have one account.

See [Accounts: security model](#accounts-security-model) for the details.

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

The dashboard's data comes only from the scheduled job; the reload buttons just re-read the latest collected data. The only other calls to the Clash of Clans API are for [clan accounts](#accounts-security-model): checking a player's API token, and looking up a signed-in player's current role.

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

### 3. Deploy

**Option A: from GitHub (auto-deploys on every push)**
1. Cloudflare dashboard > **Workers & Pages > Create > Import a repository** > pick this repo. Keep the deploy command `npx wrangler deploy`.
2. Add the API token as a **runtime** secret: open the Worker > **Settings > Variables and Secrets > Add** > Type **Secret**, name `COC_API_TOKEN`, paste the token, **Deploy**.

> [!WARNING]
> Don't use the **Variables and secrets** box inside **Settings > Build**. Those are only available while building; the running Worker can't see them, and the site will report "COC_API_TOKEN secret is not set".

**Option B: from your machine**
```bash
npm install
npx wrangler login
npx wrangler secret put COC_API_TOKEN    # paste the token when prompted
npm run deploy
```

### 4. Custom domain (optional)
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

Sign-in works locally too: browsers treat `localhost` as secure, so the `Secure` session cookie is accepted over plain `http://localhost`. Use `localhost` rather than a LAN IP.

## Accounts: security model
Accounts need **no extra setup or secrets**. They use the same `COC_API_TOKEN` and `CLAN_TAG`, and the Worker creates (and, for older deployments, upgrades) the tables itself. Nothing secret is in the repo: sessions and verification tickets are random values stored only as SHA-256 hashes, so no signing key is needed.

**Who is trusted.** Every Clash of Clans call, including the token check below, goes through the [RoyaleAPI proxy](https://docs.royaleapi.com/proxy.html) set in `COC_API_BASE`, because Cloudflare Workers have no fixed IP for the API key's allow-list. The proxy is a **trusted third party**: it sees our API key, the player's one-time in-game token, and every answer, and a malicious or compromised proxy could claim any token is valid (and so let someone verify as any clan member, including a Leader). Point `COC_API_BASE` at a proxy you run yourself if that trust isn't acceptable. Cloudflare and Clash of Clans are trusted the same way.

**Proving who you are.** The player's in-game API token is sent to the Worker once and forwarded, through the proxy, to Clash of Clans (`POST /players/{tag}/verifytoken`). It is never stored or logged, and the game changes it after each use. Before that, the Worker checks (locally, with no API call) that the tag is on the latest hourly roster, then looks the player up **live** and requires them to be in `CLAN_TAG`; if that lookup fails, verification stops with `503` before the token is sent, so the token isn't used up. Success gives a random **verification ticket** (valid 10 minutes, single use) for the second step: creating the account, or setting a new password.

**Roles are always current.** A session only says *who* you are, never what you may do. Every check looks up the player's role right now: live from the Clash of Clans API (a successful answer is reused for at most 5 minutes), and the hourly roster snapshot clears that cache for anyone whose role changed. Someone who is demoted or leaves the clan loses access within 5 minutes, and immediately once the hourly job has seen it. If the live lookup fails (error or no answer within 8 seconds), **Leader and Co-Leader access fails closed**: `requireRole` answers `503 Can't confirm your role with Clash of Clans right now` and never takes a privileged role from older data. Only non-privileged roles (Elder, Member) may then come from the roster snapshot, if it is less than 2 days old. A failed lookup is remembered for 60 seconds, so an outage doesn't mean one API call per request.

**Passwords** are 10 to 256 characters (very common or one-character-repeated ones are refused), normalised to Unicode NFC (so an accented character typed on different devices still matches), and stored with PBKDF2-SHA256 and a random 16-byte salt per user, compared in constant time. The iteration count is `PBKDF2_ITERATIONS` (default and maximum 100,000, the most Workers allow; minimum 1,000), stored per user, and an account is re-hashed with the current count the next time it signs in. Emails are trimmed, lower-cased and checked for format and length. Resetting a password ends every other session, including one being created by a sign-in that checked the old password at the same moment: each session records the account's password version, which a reset increments.

> [!NOTE]
> **CPU limit.** One PBKDF2 run at 100,000 iterations takes about 50 ms of CPU. The Workers Free plan's limit is 10 ms per request (short bursts above it are usually tolerated). If sign-ins fail in production with **error 1102** (*Worker exceeded resource limits*), lower the cost: Worker > **Settings > Variables and Secrets > Add** > Type *Text*, name `PBKDF2_ITERATIONS`, value e.g. `20000`, then **Deploy** (with `keep_vars = true` it survives later deploys). Existing accounts still sign in (each keeps its own count) and are re-hashed on their next sign-in. Fewer iterations make a stolen database cheaper to crack, so raise it again on a paid plan.

**Sessions** are 32 random bytes in a `__Host-session` cookie (`HttpOnly; Secure; SameSite=Strict; Path=/`, no `Domain`), so page scripts can't read it and other sites can't send it. They expire after 30 days without use (at most 90 days in total). Signing out deletes the session. An account keeps at most its 10 newest sessions.

**Cross-site requests.** Every state-changing request must come from the site's own origin (`Origin` header) and carry `X-Requested-With: fetch`, which a form on another site can't send. Everything except the account endpoints stays `GET`-only.

**Guessing and lockouts.** Attempts are counted in D1 per 15-minute window, keyed by IP (`CF-Connecting-IP`; IPv6 by its /64, since one subscriber normally has a whole /64) and by account, hashed so no raw IPs or emails are kept. Each attempt is **reserved before** the password is hashed or Clash of Clans is called, with one atomic `UPSERT` on a counter row, so a burst of parallel requests can't get past a limit and a request cut off mid-hash still counts. A refused attempt writes nothing.

| What | Limit per 15 minutes | Over the limit |
|---|---|---|
| Token checks (each calls Clash of Clans) | 10 per IP | `429` |
| Token checks, whole site (protects the API key) | 60 | `503` "Try again shortly" |
| Password checks for one account from one IP | 5 | `429` |
| Password checks for one account from all IPs | 30 | `429` (use *Forgot password*) |
| Password checks from one IP, any account | 20 | `429` |
| Password checks, whole site (caps CPU and D1 writes) | 100 | `503` |
| Successful sign-ins to one account | 10 | `429` |

A successful sign-in doesn't count as a failed one. Over-limit answers carry `Retry-After`. There is no per-player limit on token checks: a wrong token can't be guessed (the game makes a new random one after each use), so other people's junk tokens can never block the right one. The sign-in limits never affect verification or *Forgot password*, and a password reset (which needs the in-game token) lifts the per-account limit, so nobody can lock an owner out of their account. Someone who knows an account's email can still slow down *signing in* to it from new places for 15 minutes at a time.

The site-wide budgets are deliberate: they keep a flood of requests (from any number of IPs) from using up the CoC API key's quota or D1's free 100,000 writes per day, which the hourly collection needs (it uses about 5,000). Each failed sign-in costs at most 3 counter writes, so the worst case is roughly 30,000 auth writes a day for sign-ins and 12,000 for token checks, plus deleting the counters. The trade-off is that such a flood can make *new* sign-ins and verifications answer `503` until it stops; existing sessions keep working.

**What the site reveals.** Sign-in failures always say "Email or password is wrong", and unknown emails take as long to check as known ones. Whether a player already has an account is only shown *after* proving ownership of that player, so nobody can probe other players' tags. Registration does say when an email is already used (otherwise a typo would be impossible to fix), but that answer uses up the verification ticket, so each check costs a fresh in-game token and a site-wide-limited token check; the user is asked to verify again. Answers that reveal nothing about other accounts (a badly formed email, a weak password, or "this player already has an account", which verification already showed) keep the ticket usable.

**Known limitations.** Emails are never confirmed (no emails are sent), so a clan member can register with someone else's address first ("squatting"). The real owner then has to use another address; this can't take over an account, since sign-in is per player and every account needs that player's in-game token. Rate-limit windows are fixed 15-minute blocks, so up to twice a limit can be used across a window boundary.

**Headers and hardening.** Everything under `/api/auth/` is sent with `Cache-Control: no-store`, and all API responses carry `nosniff`, `frame-ancestors 'none'`, a deny-all CSP, `Referrer-Policy`, `Permissions-Policy` and HSTS. Static files get theirs from [`public/_headers`](public/_headers): a CSP that allows scripts only from the site and the exact Chart.js / Excel / PDF files on cdnjs (no inline scripts), plus the same framing, sniffing and referrer protections. If you change a CDN script URL in `index.html` or `js/export.js`, update `_headers` too. Request bodies are limited to 4 KB of JSON, all D1 queries use bound parameters, every Clash of Clans request times out after 8 seconds, and expired sessions, tickets, rate-limit counters and cached roles are deleted by the hourly job.

**Using it in new endpoints.** `worker/auth.js` exports:
- `requireRole(req, env, roles)`: resolves `{ tag, name, role }` when the request is signed in and the user's *current* role is one of `roles` (`'leader'`, `'coLeader'`, `'admin'` (Elder), `'member'`); otherwise throws an `Error` with `.status` 401 (not signed in), 403 (role not allowed) or 503 (role can't be confirmed right now; it has `.retryAfter`). For non-GET requests it also enforces the CSRF rules above. Pass any `.status` through to the client.
- `getSession(req, env)`: `{ tag, name, role }` or `null` (`role` is `null` when the player is no longer in the clan). When Clash of Clans can't be reached it adds `roleUnconfirmed: true`, and `role` is then at most a non-privileged role. Use it for display; authorise with `requireRole`.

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
| `GET /api/auth/me` | `{ user: { tag, name, role } }` for the signed-in user (current role), or `{ user: null }`. Never cached |
| `POST /api/auth/verify` | `{ tag, token }` (in-game API token) → `{ ticket, tag, name, role, hasAccount, expiresIn }` |
| `POST /api/auth/register` | `{ ticket, email, password }` → creates the account and signs in |
| `POST /api/auth/login` | `{ email, password }` → signs in |
| `POST /api/auth/logout` | Ends this session |
| `POST /api/auth/reset` | `{ ticket, password }` → new password, signs out all other sessions, signs in |

`POST` and `PUT` requests need `Content-Type: application/json`, `X-Requested-With: fetch` and a same-origin `Origin` header. Bodies are limited to 4 KB for the account endpoints and 16 KB for war plans. Errors are `{ error, field?, code? }` with a 4xx status, or `502`/`503` when Clash of Clans can't be reached or a site-wide limit is reached (with `Retry-After`); unexpected failures are a plain `500 { "error": "Something went wrong." }` (details only in the Worker's logs). War-plan responses are `Cache-Control: private, no-store`; the public data endpoints are cached for a minute in the browser and at the edge until the next collection.

## Project layout
```
public/       Static dashboard (HTML, CSS, JS modules; no build step)
  js/views/   One module per page
  js/predict.js  War outcome simulation
  _headers    Security headers for the static files
  privacy.html, terms.html  Privacy Policy and Terms of Service (/privacy, /terms)
worker/       Cloudflare Worker: API, scheduled collector, D1 schema
  auth.js     Clan accounts: verification, sessions, current-role checks
wrangler.toml Worker name, clan tag, cron schedule, D1 binding
```
