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
Regular wars (two attacks each) have a **war plan** on the war page, shared by the whole clan. By default it's **mirror**: everyone's target is the enemy base at their own map position. Leaders and Co-Leaders (signed in) can:
- mark members who are **opted out** of the war, and pick who takes their base (a member can end up with more than one), or press **Shift targets** to move everyone below them up one, with the leftover bottom bases going to the bottom members
- switch to **custom** and set the attacker for every enemy base
- set the rules: how many hours before the end a base opens to anyone (8 by default), and whether clean-up is limited to second attacks; **Use these rules by default** saves them for wars without their own plan

The rules checked: your first attack goes on your own base; once 8 hours or less are left, anyone may hit a base its assigned attacker hasn't attacked; a base its attacker hit without three stars may be cleaned up with a second attack; anything else is a violation. Everyone can see the plan; **Check violations** opens the report below for that war.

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
| War plan violations | Every attack of one war (or the last 5, 10 or all tracked regular wars) checked against its war plan: on target, allowed (open base or clean-up), violation or can't tell, plus missed attacks and opted-out members who attacked anyway. Per-member summary and the reason for each verdict. Wars without a saved plan use mirror with nobody opted out |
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

Only the scheduled job talks to the Clash of Clans API. The reload buttons on the dashboard just re-read the latest collected data.

Setup is zero-config on the database side: `wrangler deploy` creates the D1 database, and the Worker creates its tables on first use. On a brand-new deployment the Worker also runs a first collection as soon as the site is opened, retrying every 5 minutes until it succeeds, so you don't have to wait for the top of the hour.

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
Open the Worker > **Settings > Domains & Routes > Add > Custom domain** (e.g. `clash.example.com`). The domain's DNS must be on Cloudflare.

### Checking it works
Open the site. The header shows when data was last collected, and turns red with **Update failed** if collection is failing; hover over it (or open `/api/status`) to see the error:

| Error | Fix |
|---|---|
| `COC_API_TOKEN secret is not set` | Add the secret under **Settings > Variables and Secrets** (not Build) |
| `accessDenied` / `Invalid authorization` | Allow IP `45.79.218.79` on your API key, or check the token |
| `notFound` on the clan | Check `CLAN_TAG` in `wrangler.toml` |

To change how often data is collected, edit `crons` in `wrangler.toml` (the full collection runs on the hour; the deadline windows are in `warDeadlineSoon` in `worker/collect.js`).

## Local development
```bash
cp .dev.vars.example .dev.vars             # add your token
npm install
npm run dev                                # http://localhost:8787
curl "http://localhost:8787/__scheduled"   # run the hourly job once
```

## API
| Endpoint | Returns |
|---|---|
| `GET /api/clan` | Latest clan profile with roster |
| `GET /api/members?date=YYYY-MM-DD` | Roster on a given day |
| `GET /api/members/dates` | Days with roster snapshots |
| `GET /api/wars` | Every tracked war (regular + CWL) |
| `GET /api/cwl` | CWL seasons with group and all wars |
| `GET /api/raids` | Raid Weekends |
| `GET /api/history` | Daily clan counters, joins/leaves, war log |
| `GET /api/players/:tag` | One member's daily history |
| `GET /api/donations?from=YYYY-MM-DD` | Every member's daily donated/received counters from that day on (all days if omitted) |
| `GET /api/status` | Result of the last collection |
| `GET /api/war-plans` | All saved war plans by war id, plus the clan's default rules |
| `GET /api/war-plans/:id` | One war's plan (`null` if none is saved) and the default rules |
| `PUT /api/war-plans/:id` | Save a regular war's plan: `{ strategy: "mirror" \| "custom", optedOut: [tag], assignments: { memberTag: [enemyTag] }, rules: { openHoursLeft, cleanupSecondAttackOnly } }`. Signed-in Leaders and Co-Leaders only; every tag must be in that war, each enemy base can be assigned once |
| `PUT /api/war-plans/defaults` | Save the default rules: `{ rules: { ... } }`. Leaders and Co-Leaders only |

## Project layout
```
public/       Static dashboard (HTML, CSS, JS modules; no build step)
  js/views/   One module per page
  js/predict.js  War outcome simulation
worker/       Cloudflare Worker: API, scheduled collector, D1 schema
wrangler.toml Worker name, clan tag, cron schedule, D1 binding
```
