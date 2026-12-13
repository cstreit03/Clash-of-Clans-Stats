# CoC Clan Stats Dashboard

A free, self-hosted dashboard for your Clash of Clans clan: wars with live win/draw/loss predictions, war plans, Clan War League with a member scorecard, raid weekends, Clan Games, roster history and exportable Excel/PDF reports. Works on phones and desktops, in light and dark mode.

**Fork it, add your clan tag and an API key, and deploy it to your own Cloudflare account in about 15 minutes.** It runs on Cloudflare's free tier: no server to look after, no database to set up, nothing to pay.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cstreit03/clash-of-clans-stats)

![Overview](demo-images/overview.png)

> [!NOTE]
> The screenshots use made-up demo data: **Seeded Clan**, its members and the *Sample Rival* clans aren't real. You can load the same data yourself with `npm run demo` ([Try it locally](#try-it-locally-with-demo-data)).

## Contents
- [Features](#features)
- [Screenshots](#screenshots)
- [Deploy your own (fork + Cloudflare)](#deploy-your-own)
  - [What you need](#what-you-need)
  - [Variables and secrets](#variables-and-secrets)
  - [Optional: custom domain](#optional-custom-domain)
  - [Optional: Sign in with Discord](#optional-sign-in-with-discord)
  - [Optional: Cloudflare Access for extra protection](#optional-cloudflare-access-for-extra-protection)
  - [Keeping your fork up to date](#keeping-your-fork-up-to-date)
  - [Troubleshooting](#troubleshooting)
- [Try it locally with demo data](#try-it-locally-with-demo-data)
- [Feature details](#feature-details)
- [How it works](#how-it-works)
- [Accounts: security model](#accounts-security-model)
- [API](#api) · [Project layout](#project-layout)

## Features

| | Feature | What you get | Why it helps |
|---|---|---|---|
| <img src="demo-images/icons/overview.svg" width="20" height="20" alt=""> | **Overview** | Members and 30-day change, recent form, all-time wins, capital gold, the current war with its prediction, recent results and the membership trend | The state of the clan on one screen |
| <img src="demo-images/icons/wars.svg" width="20" height="20" alt=""> | **Live war predictions** | Win / draw / loss chances from 2,000 simulations of the remaining attacks, updated through battle day, with the pre-war prediction kept for comparison | Know whether to push for stars or clean up, and see how good the model has been |
| <img src="demo-images/icons/wars.svg" width="20" height="20" alt=""> | **War history & breakdowns** | Every war (tracked + public war log), filterable; per war: our attacks, their attacks, base-by-base matchups, three-stars, misses, bases left to clean up | Spot who carries, who misses, and which bases keep holding |
| <img src="demo-images/icons/wars.svg" width="20" height="20" alt=""> | **War plans** | Mirror by default; Leaders and Co-Leaders assign targets, opt members out and shift several at once; a violations report checks every attack against the plan | Plans everyone can see in one place, and fair, automatic rule checks |
| <img src="demo-images/icons/cwl.svg" width="20" height="20" alt=""> | **Clan War League** | Group standings with the war-win bonus, our rounds, and a member scorecard scored with rules you set (Excel export keeps the formulas live) | Pick the CWL roster and hand out bonuses on data, not memory |
| <img src="demo-images/icons/raids.svg" width="20" height="20" alt=""> | **Raid Weekends** | Capital gold, attacks, stars and damage per player; our raids and defenses | See who uses their raid attacks |
| <img src="demo-images/icons/members.svg" width="20" height="20" alt=""> | **Clan Games** | Every member's points, reward tiers, bonus earned and maxed, past games (worked out from achievements, since the API has no Clan Games endpoint) | Who actually helped reach the top tier |
| <img src="demo-images/icons/members.svg" width="20" height="20" alt=""> | **Members & player profiles** | Search and sort, the roster on any past date, tenure, donations over time, every war attack | Promotions and kicks backed by history |
| <img src="demo-images/icons/reports.svg" width="20" height="20" alt=""> | **11 reports, Excel & PDF** | Member war performance, war stats, prediction track record, war-plan violations, CWL scorecard, membership, donations, inactive members, raids, Clan Games, roster composition | Share results in Discord or a spreadsheet in one click |
| <img src="demo-images/icons/account.svg" width="20" height="20" alt=""> | **Blacklist & alerts** | Leaders keep a list of removed players with a reason; if one joins again, an alert appears on the bell within 5 minutes | Rule-breakers don't slip back in unnoticed |
| <img src="demo-images/icons/account.svg" width="20" height="20" alt=""> | **Sign in with Discord** (optional) | No passwords or emails; members prove their player with the in-game API token; roles always come from the game | Leader tools stay with your actual leaders, with no admin list to maintain |
| <img src="demo-images/icons/mobile.svg" width="20" height="20" alt=""> | **Mobile, light/dark, accessible** | Bottom tab bar on phones, theme toggle, keyboard and screen-reader support (WCAG 2.1 AA) | Works for everyone in the clan, on any device |
| ☁️ | **Free, zero-maintenance hosting** | One Cloudflare Worker + a D1 database, both on the free plan; data collected hourly (every 5 minutes near a war's end) | Nothing to run or pay for; history builds up on its own |
| 🔒 | **Private by design** | Secrets only in Cloudflare, war plans and blacklist visible only to signed-in members, hardened headers and rate limits | Safe to share the link with your clan |

## Screenshots

| Wars | War breakdown |
|---|---|
| ![Wars](demo-images/wars.png) | ![War detail](demo-images/war-detail.png) |
| **War plan (Leaders and Co-Leaders)** | **CWL standings** |
| ![War plan](demo-images/war-plan.png) | ![CWL](demo-images/cwl.png) |
| **CWL member scorecard** | **Raid Weekends** |
| ![CWL scorecard](demo-images/cwl-scorecard.png) | ![Raids](demo-images/raids.png) |
| **Clan Games** | **Members** |
| ![Clan Games](demo-images/games.png) | ![Members](demo-images/members.png) |
| **Player profile** | **Reports** |
| ![Player](demo-images/player.png) | ![Reports](demo-images/reports.png) |
| **Clan war statistics report** | **Blacklist & alerts** |
| ![War statistics](demo-images/report-war-stats.png) | ![Blacklist](demo-images/blacklist.png) |

<p>
<img src="demo-images/mobile.png" alt="Mobile, dark" width="280">
<img src="demo-images/mobile-light.png" alt="Mobile, light" width="280">
</p>

## Deploy your own

Each copy of this dashboard tracks **one clan** and runs in **your own** Cloudflare account, with your own API key. Nothing is shared with this repository or anyone else's deployment.

> [!WARNING]
> **Players trust whoever runs a copy with their in-game API token.** This code never stores the token, but a modified copy could. A token can't log in to anyone's game account, but a fresh one could be used to claim that player on another site that verifies players the same way. Only deploy code you've read, don't add code that keeps or logs tokens, and tell your clan to link only on a site run by someone they trust.

### What you need
- A **GitHub** account (to fork the repo, so Cloudflare can deploy it and redeploy on every change).
- A free **Cloudflare** account: [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up).
- A free **Clash of Clans developer** account, for the API key: [developer.clashofclans.com](https://developer.clashofclans.com).
- Your **clan tag** (in game: open your clan's profile; the tag starting with `#` is under the name).
- Optional: a domain on Cloudflare (for a nicer address), and a Discord application (for member sign-in).

### Step 1: Create a Clash of Clans API key
1. Sign in at [developer.clashofclans.com](https://developer.clashofclans.com) > your name > **My Account** > **Create New Key**.
2. Give it any name and description. Under **Allowed IP Addresses** enter **`45.79.218.79`**.
3. Create it, open it and copy the **Token**. Keep it somewhere safe for step 4; you'll paste it into Cloudflare, never into the repo.

Why that IP? Clash of Clans keys only work from the IP addresses you list, and Cloudflare Workers don't have a fixed IP. `45.79.218.79` is the free [RoyaleAPI proxy](https://docs.royaleapi.com/proxy.html), which the Worker sends its requests through. (See [Who is trusted](#accounts-security-model) if you'd rather run your own proxy.)

### Step 2: Fork the repository and set your clan
1. Click **Fork** at the top of this page and create the fork in your account.
2. In your fork, open **`wrangler.toml`** and click the pencil icon to edit it on GitHub. Change two lines:
   ```toml
   name = "my-clan-stats"        # your Worker's name: lowercase letters, digits and dashes
   ...
   [vars]
   CLAN_TAG = "#YOURTAG"         # your clan tag, including the #
   ```
   Leave everything else as it is. **Commit changes**.

> [!TIP]
> Prefer one click? The **Deploy to Cloudflare** button at the top does steps 2 and 3 for you: it copies the repo into your GitHub account, creates the database and Worker, and asks for `CLAN_TAG` and `COC_API_TOKEN` along the way. You can then skip to [step 5](#step-5-open-your-dashboard).

### Step 3: Deploy it on Cloudflare
1. In the [Cloudflare dashboard](https://dash.cloudflare.com) open **Workers & Pages** > **Create** > **Import a repository** (connect your GitHub account when asked, and give it access to your fork).
2. Pick your fork. Keep the defaults: the **deploy command** is `npx wrangler deploy`, no build command needed.
3. **Deploy**. The first deploy creates the Worker and its D1 database (`coc-stats`) by itself; the Worker creates its tables on first use. There are no migrations to run.

From now on every commit to your fork's main branch redeploys automatically.

### Step 4: Add your API key (and other secrets)
Open the Worker > **Settings** > **Variables and Secrets** > **Add**:
- Type **Secret**, name **`COC_API_TOKEN`**, value: the token from step 1. **Deploy**.

> [!WARNING]
> Use **Settings > Variables and Secrets**, not the *Variables and secrets* box under **Settings > Build**. Build variables only exist while building; the running Worker can't see them and the site will say "COC_API_TOKEN secret is not set".

`keep_vars = true` in `wrangler.toml` keeps whatever you add here across future deploys.

### Step 5: Open your dashboard
Open the Worker's address (shown on its page, like `https://my-clan-stats.<your-subdomain>.workers.dev`). On a brand-new deployment the first collection starts as soon as you open the site and takes about a minute; after that the Worker updates on its own every hour. The pill in the header shows when data was last collected, and turns red with **Update failed** if something's wrong (see [Troubleshooting](#troubleshooting)).

History builds up from the day you deploy: membership, donations and tracked wars start then (the clan's public war log fills in older war results). CWL shows from the next league week.

### Variables and secrets

| Name | Where to set it | Type | Required | Example / notes |
|---|---|---|---|---|
| `name` | `wrangler.toml` (top) | — | Yes | `my-clan-stats`. The Worker's name and its `workers.dev` address |
| `CLAN_TAG` | `wrangler.toml` under `[vars]` | Text | Yes | `#2PYQ8LUV0`. Must include the `#` |
| `COC_API_BASE` | `wrangler.toml` under `[vars]` | Text | Preset | `https://cocproxy.royaleapi.dev/v1`. Only change it if you run your own proxy |
| `COC_API_TOKEN` | Cloudflare: Worker > **Settings > Variables and Secrets** | **Secret** | Yes | The Clash of Clans API token (IP `45.79.218.79` allowed) |
| `DISCORD_CLIENT_ID` | Cloudflare, same place | Secret | For sign-in | Your Discord application's Client ID |
| `DISCORD_CLIENT_SECRET` | Cloudflare, same place | Secret | For sign-in | Your Discord application's Client Secret |
| `SITE_ORIGIN` | Cloudflare, same place | Text or Secret | For sign-in | `https://clash.example.com` (no trailing slash). The address people use to open the site |
| `DISCORD_REDIRECT_URI` | Cloudflare, same place | Text | No | Instead of `SITE_ORIGIN`: the full callback URL |

Values in `wrangler.toml` are public (they're in your repo) and are applied on every deploy, so a dashboard change to `CLAN_TAG` is overwritten by the next deploy: change it in the file. Secrets live only in Cloudflare and never go in the repo. From your own computer, `npx wrangler secret put COC_API_TOKEN` does the same as the dashboard (see [Deploying from your computer](#deploying-from-your-computer)).

### Optional: custom domain
Open the Worker > **Settings** > **Domains & Routes** > **Add** > **Custom domain** (e.g. `clash.example.com`). The domain's DNS must be on Cloudflare (adding a domain to Cloudflare is free). A custom domain also turns on the edge cache for the API, which keeps the free-tier database limits far away even with lots of visitors.

### Optional: Sign in with Discord
Without this the site works, but war plans and the blacklist stay hidden and the account page says "Sign-in isn't set up yet". No bot and no privileged intents are needed.
1. Open [discord.com/developers/applications](https://discord.com/developers/applications) > **New Application**, give it a name members will recognise (it's shown on Discord's sign-in page).
2. **OAuth2 > Redirects > Add Redirect**: `https://<your domain>/api/auth/discord/callback` (exactly; e.g. `https://clash.example.com/api/auth/discord/callback`, or your `workers.dev` address). Add `http://localhost:8787/api/auth/discord/callback` too if you want to sign in locally. **Save Changes**.
3. On the same page copy the **Client ID**, and **Reset Secret** to get the **Client Secret** (it's shown once).
4. Add `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `SITE_ORIGIN` to the Worker like the API key in step 4 (see the [table](#variables-and-secrets)). `SITE_ORIGIN` must match the redirect from step 2 exactly, minus `/api/auth/discord/callback`.

Members then press **Sign in**, approve on Discord, and link their player once with the in-game API token (*Settings > More Settings > API Token*). Leaders and Co-Leaders get the war plan editor, the blacklist and its alerts. Details: [Accounts: security model](#accounts-security-model).

If any of the three settings is missing (or the redirect isn't `https`, except on `localhost`), sign-in shows as not set up and `/api/auth/discord/*` answers `503`. If you open the site on another address (say `*.workers.dev` while `SITE_ORIGIN` is your custom domain), *Sign in* first moves you to `SITE_ORIGIN`.

### Optional: Cloudflare Access for extra protection
Not required. The dashboard is public by default, like a clan page on a stats site: it shows the clan's game data, while war plans and the blacklist already need a signed-in clan member. If you'd rather only your clan can open the site at all, put [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/) in front of it. It's part of Cloudflare Zero Trust, free for up to 50 users.

- **On the `workers.dev` address:** Worker > **Settings > Domains & Routes** > `workers.dev` > **Enable Cloudflare Access**, then **Manage Cloudflare Access** to choose who may in (e.g. a list of emails, or a login method like a one-time PIN by email, GitHub or Google).
- **On a custom domain:** [Zero Trust dashboard](https://one.dash.cloudflare.com) > **Access** > **Applications** > **Add an application** > **Self-hosted**, with your domain (e.g. `clash.example.com`) and an **Allow** policy for the people you want.

Tips:
- Protect every address the site answers on. With a custom domain, either protect `workers.dev` too or turn it off (**Domains & Routes** > `workers.dev` > **Disable**), so nobody can go around Access. The same goes for **Preview URLs**.
- The hourly data collection keeps working: it runs inside Cloudflare and doesn't go through Access.
- Discord sign-in works behind Access: people pass Access first, then sign in with Discord as usual.

### Keeping your fork up to date
On GitHub, open your fork and click **Sync fork** > **Update branch** whenever this repository has changes you want. Cloudflare redeploys automatically. Your data stays in your D1 database and isn't touched by updates. If GitHub reports a conflict in `wrangler.toml`, keep your own `name` and `CLAN_TAG` lines and take the rest from upstream.

### Deploying from your computer
Instead of the Git integration, you can deploy with Node 18+:
```bash
npm install
npx wrangler login
npx wrangler secret put COC_API_TOKEN           # paste the token when prompted
npx wrangler secret put DISCORD_CLIENT_ID       # optional: Sign in with Discord
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put SITE_ORIGIN             # e.g. https://clash.example.com
npm run deploy
```

### Troubleshooting
Hover over the header's status pill (or open `/api/status`) to see why a collection failed. `/api/status` only gives a short reason (for API errors, the status code and the Clash of Clans `reason`, such as `CoC API 403 (accessDenied.invalidIp)`); the full message is in the Worker's logs.

| Error | Fix |
|---|---|
| `COC_API_TOKEN secret is not set` | Add the secret under **Settings > Variables and Secrets** (not Build), then reload |
| `accessDenied` / `accessDenied.invalidIp` | Allow IP `45.79.218.79` on your API key, or check that you pasted the whole token |
| `clan not found` | Check `CLAN_TAG` in `wrangler.toml` (with the `#`) |
| `CLAN_TAG is not set in wrangler.toml` | Set `CLAN_TAG` under `[vars]` in `wrangler.toml` |
| Sign in says "isn't set up yet" | Add all three Discord settings, and check `SITE_ORIGIN` matches the Discord redirect |

To change how often data is collected, edit `crons` in `wrangler.toml` (the full collection runs on the hour; the deadline windows are in `warDeadlineSoon` in `worker/collect.js`).

## Try it locally with demo data
See the whole dashboard on your own computer without an API key, using the made-up **Seeded Clan** from the screenshots:
```bash
npm install
npm run demo        # fills a local database with demo data and starts http://localhost:8787
```
The demo data lives only in Wrangler's local database (`.wrangler/`); it never touches a deployed site. It covers about five months of roster history, 30-odd tracked wars plus a war in progress, a finished CWL week, ten raid weekends, three Clan Games and a few blacklist entries. The generator is [`scripts/demo-seed.mjs`](scripts/demo-seed.mjs).

To work against your real clan instead:
```bash
cp .dev.vars.example .dev.vars             # add your token
npm run dev                                # http://localhost:8787
curl "http://localhost:8787/__scheduled"   # run the hourly job once
```

Sign-in works locally too: set `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` and `SITE_ORIGIN=http://localhost:8787` in `.dev.vars` and add `http://localhost:8787/api/auth/discord/callback` as a redirect in the Discord application. Browsers treat `localhost` as secure, so the `Secure` cookies are accepted over plain `http://localhost`. Use `localhost` rather than a LAN IP.

## Feature details

### <img src="demo-images/icons/overview.svg" width="20" height="20" alt=""> Overview
Headline numbers (members and 30-day change, recent form, all-time wins, capital gold), the current war with its prediction, recent results, the membership trend and the clan profile.

### <img src="demo-images/icons/wars.svg" width="20" height="20" alt=""> Wars
The current war sits on top: preparation or battle day, a countdown, and the **predicted chance of a win, draw or loss**. Below it is the full war history (tracked wars plus the clan's public war log), filterable by result, war type and opponent. Results only appear once a war has ended.

![Wars](demo-images/wars.png)

Each tracked war opens a breakdown: scoreboard, prediction (with how it was calculated), averages, three-stars, attacks left or missed, bases to clean up, and the line-up three ways: **our attacks**, **their attacks**, and **base-by-base matchups**. Export any war to Excel or PDF.

![War detail](demo-images/war-detail.png)

#### War plan
Regular wars (two attacks each) have a **war plan** on the war page, shared inside the clan. Plans are **private to clan members**: you need to be signed in (see [Clan accounts](#accounts-security-model)) with a player who is in the clan right now to see them (everyone else sees "Sign in as a clan member to see war plans"; the rest of the war page stays public). By default it's **mirror**: everyone's target is the enemy base at their own map position. Leaders and Co-Leaders (signed in) can:
- see the line-up as a table (position, name, Town Hall, opted out, targets). Each member's targets show as chips with an **×** to remove; **+ Add target** lists only bases nobody has yet (position, name, Town Hall), up to two per member
- tick who is **opted out**, which frees their base
- change several members at once: tick them (the top box selects everyone who isn't opted out; Shift-click or the range picker selects a range), then **Move up/down by N** (each one's targets move N bases) or **Reset to mirror**. Anyone who'd land on a base held by someone not selected is left without one and named, so you can give them a target by hand. Two separate gaps take two moves (e.g. with #3 and #6 out: #4–#5 up 1, then #7 down up 2). Enemy bases nobody is attacking are listed in a table under the line-up

The rules are fixed and always apply (there's nothing to set): your first attack goes on your own base; a base nobody is assigned to (opted out, or never given to anyone) is free for anyone at any time; once 8 hours or less are left, anyone may hit a base its assigned attacker hasn't attacked; a base its attacker hit without three stars may be cleaned up with a second attack; anything else is a violation. **Check violations** opens the report below for that war.

![War plan](demo-images/war-plan.png)

The card shows who saved the plan and when. If two people edit at once, the second save is refused ("Someone else saved this plan") and offers to load the latest version, so nobody overwrites a plan they haven't seen. Once a war has ended its plan is part of the record: only the **Leader** can still change it.

**New sign-ups can't change plans straight away.** To limit the damage from a clan takeover or a rogue Co-Leader, an account can't change any plan until an hour after it was linked to its player *and* the clan has synced since then. A war's plan can only be changed by accounts linked before that war's preparation day started, so someone who signs up mid-war plans the next war, not the current one. The same goes for the default rules while a running war without a saved plan uses them. Unlinking and linking again (or moving a player to another Discord account) counts as signing up again. The war page says why editing is locked.

#### How the prediction works
Every remaining attack is simulated 2,000 times (1,200 for wars bigger than 30 v 30):
- **Attacker skill.** Our clan's level comes from its war log. Each member is then adjusted up or down from that level by their own tracked attacks, allowing for the Town Halls they hit. The opponent's level comes from **their public war log**, which the Worker fetches when a war starts. If their log is private, it comes from how our recent opponents performed against us (a private log hides losses, so a win count alone isn't used).
- **Town Hall gap.** Attacking up is penalised and capped; attacking down helps a little.
- **Attack usage.** How often each side actually uses its attacks. Each simulation draws one usage level and pace for each clan (a clan tends to push or not as a whole), so a late comeback isn't averaged away.
- **Form.** Every run draws each clan's level from its recent wars, so good and bad days, perfect clears that end in draws, and upsets happen as often as they really do.

**It adapts as the war goes on.** Each clan's form is re-weighted by how well it explains the attacks already made, each attacker's skill moves toward how they're doing, and attacks not made yet count for less as battle day runs out. A clan behind the usual pace may be one that doesn't use its attacks, or one that attacks at the last minute; the model weighs both by how well they explain the attacks made so far (the opponent is assumed more likely to be a late attacker, since their habits are unknown).

**100% only when it's settled.** The chances show 100% or 0% only once no remaining attack can change the result (the trailing clan can't catch up even by three-starring every open base with every attack left). Otherwise a near-certain result shows as >99% or <1%. The Worker records how far the war has got every hour, so the model also learns when your wars' attacks usually happen.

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
Pick a report, view it, export it to **Excel or PDF**. Exports are styled like the site: a dark header with the clan's badge, name, tag, level and member count, gold accents and dark table headers (the PDF repeats the header and adds page numbers on every page; every Excel sheet has it above a frozen, filterable table).

| Report | What's in it |
|---|---|
| Member war performance | Attacks used/missed, usage %, stars, avg stars, 3-star rate, avg destruction, TH targeted, stars conceded. Filter by time range, war type, current/former members |
| Clan war statistics | Record and win rate, star rate, wins/losses/draws by month, stars won per war, every war result |
| Prediction track record | How the pre-war predictions of recent tracked wars compared with the results, with an accuracy score |
| War plan violations | Every attack of one war (or the last 5, 10 or all tracked regular wars) checked against its war plan: on target, allowed (open base, free base or clean-up), violation or can't tell, plus missed attacks and opted-out members who attacked anyway. Per-member summary and the reason for each verdict. Wars without a saved plan use mirror with nobody opted out. Clan members only (signed in) |
| CWL scorecard | The scorecard above, for any recorded season |
| Membership | Members per day, weekly joins/departures, roster change log, tenure |
| Donations | Donated, received, net and ratio for any snapshot date |
| Inactive members | Current members who missed war attacks, donated few troops or received few troops over a time range, one table per signal, with adjustable thresholds; donations are summed across season resets and counted only since a member joined. Filter by war type |
| Raid Weekends | Capital gold per weekend and a player-by-weekend gold sheet |
| Clan Games | Clan points, reward tiers reached, participants, bonus earned and maxed per Clan Games, a chart of clan points against the top tier, and every player's points across the last 3, 6, 12 or all tracked Clan Games. Filter by current/former members |
| Roster composition | Town Hall levels, roles and leagues |

![Reports](demo-images/reports.png)

![Clan war statistics](demo-images/report-war-stats.png)

### <img src="demo-images/icons/members.svg" width="20" height="20" alt=""> Members & player profiles
Search, filter by role, sort, and look at the roster on any past date. Each player has a profile: tenure, war attacks and misses, average stars, capital gold, donations over time and every war attack, also exportable.

![Members](demo-images/members.png)

![Player profile](demo-images/player.png)

### <img src="demo-images/icons/raids.svg" width="20" height="20" alt=""> Raids
Per-weekend player summary (attacks, capital gold, stars, damage), our raids on other capitals, and defenses.

![Raids](demo-images/raids.png)

### Clan Games
Each Clan Games gets a page with every member's points, the clan total against the six reward tiers, who earned the bonus reward (4,000 points), who maxed out at 10,000 (extra points only add to the clan total) and who hasn't started, with Excel and PDF export. Past games stay selectable.

The Clash of Clans API has no Clan Games endpoint (and no schedule), so points come from each player's **Games Champion** achievement, which counts every Clan Games point they have ever earned and only moves while Clan Games run. Every member is read every 6 hours, all month. The first time anyone's value rises, the games have started: each member's last reading from before then is their baseline, and members are read every 30 minutes. Once nobody's value has changed for 36 hours, the games are over. Points are the latest value minus the baseline, so no dates are assumed and points earned before the start was noticed still count. Members with no reading from before the start (joined during the games, or a deployment that began mid-games) are marked **Joined late**: points they earned before their first reading are missing. Points earned for another clan during the same games count too, since the achievement can't tell them apart.

![Clan Games](demo-images/games.png)

### Blacklist & alerts
Leaders and Co-Leaders (signed in) keep a **blacklist** of players removed for breaking clan rules: search a tag (or paste the game's share link), check it's the right player, and add a reason. Whenever a blacklisted player is in the clan again (checked every 5 minutes while the list has entries, and at every hourly sync), an **alert** appears on the bell in the header for every Leader and Co-Leader, and stays until someone marks it handled, even if the player has left again. The list and its alerts are visible only to Leaders and Co-Leaders, and new accounts wait an hour before they can change it, like war plans.

![Blacklist](demo-images/blacklist.png)

### <img src="demo-images/icons/mobile.svg" width="20" height="20" alt=""> Mobile, light/dark and accessibility
- Bottom tab bar on phones; on desktop a rail of square icon buttons down the left. Pages with several views (CWL, Raids, a war's line-up) switch between them with a sub-menu centred above the view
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

Sign-in needs a small Discord application: see [Optional: Sign in with Discord](#optional-sign-in-with-discord). See [Accounts: security model](#accounts-security-model) for the details.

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

**Clan Games readings** happen in the 5-minute runs, not the hourly one (which already uses most of the Worker's 50 outgoing requests per run): each reads up to 20 members whose reading is due (every 6 hours, or every 30 minutes while Clan Games run), oldest first. That's about 200 player lookups a day, and one row per member per Clan Games.

The API gives each attack an order but no time, so the hourly runs during battle day also record how many attacks had been made by then. The violations report uses this to tell whether an attack came before or after a base opened to anyone; when the hour can't settle it (or a war was tracked before this was recorded) the attack shows as **can't tell** rather than a guess.

The dashboard's data comes from the scheduled job, plus the header's status button (*Updated … ago*), which runs the same full collection on demand. A sync can run at most once every 15 minutes for the whole site (one shared cooldown, taken atomically, so many visitors clicking at once start one collection), and not within 15 minutes of the last successful collection; until then the button just re-reads the latest collected data, and its tooltip says how many minutes are left. The only other calls to the Clash of Clans API are for [clan accounts](#accounts-security-model): checking a player's API token when a Discord account is linked, and looking up a signed-in player's current role (cached for 5 minutes). Discord is only called while someone signs in.

Setup is zero-config on the database side: `wrangler deploy` creates the D1 database, and the Worker creates its tables on first use. On a brand-new deployment the Worker also runs a first collection as soon as the site is opened, retrying every 5 minutes until it succeeds, so you don't have to wait for the top of the hour. Collections never overlap: each run takes a lease in the database first (a run that dies frees it after 10 minutes).

**Staying inside the free tier.** Page loads are cheap on purpose (D1 allows 5 million rows read a day, and a request gets 10 ms of CPU):
- the public data endpoints are cached at Cloudflare's edge until the next collection, so repeat visits don't touch the database at all (the cache key is the URL plus the time of the last collection; nothing that depends on who is signed in is cached)
- membership history (joins, departures, join dates) is worked out once per collection and stored ready to serve, instead of being recomputed from every daily roster on each request
- wars are sent as stored, without decoding and re-encoding them; for other clans' CWL wars only the scores are kept
- donation history covers at most the last 400 days per request

## Accounts: security model
Accounts need the three Discord settings from [Optional: Sign in with Discord](#optional-sign-in-with-discord) and otherwise the same `COC_API_TOKEN` and `CLAN_TAG`. The Worker creates its tables itself. Nothing secret is in the repo, and no passwords or emails exist anywhere: sessions are random values stored only as SHA-256 hashes, and neither a sign-in in progress nor a link ticket is stored at all (each travels in an encrypted cookie, below), so **a Discord account that signs in but never links a player leaves nothing in the database except the rate-limit counters** (keyed by HMAC, deleted within about an hour). The three keys the Worker needs (one to seal each of those two cookies, and one to key the rate-limit counters) are derived with HKDF from `DISCORD_CLIENT_SECRET` (the counters fall back to `COC_API_TOKEN`), each with its own fixed label, so there is no extra secret to set. Resetting the Discord client secret cancels sign-ins and links in progress (their cookies can no longer be opened; you just sign in again) and starts the counters afresh; nothing else changes.

**Who proves what.**
- **Discord proves the Discord account.** Signing in is Discord's OAuth2 authorization code flow with PKCE (`S256`), asking only for the `identify` scope. Discord's access token is used once, to read the user id and name from `/users/@me`, and then dropped: it is never stored or logged (no refresh token is kept either).
- **The in-game API token proves the player, once**, when a Discord account is linked to it. The token is sent to the Worker once and forwarded, through the proxy, to Clash of Clans (`POST /players/{tag}/verifytoken`). It is never stored or logged, and the game changes it after each use.
- **The game decides the role**, live, on every check (below). A link only says *who* you are.

**Who is trusted.** Discord is trusted to tell us which Discord account signed in. Every Clash of Clans call, including the token check, goes through the [RoyaleAPI proxy](https://docs.royaleapi.com/proxy.html) set in `COC_API_BASE`, because Cloudflare Workers have no fixed IP for the API key's allow-list. The proxy is a **trusted third party**: it sees our API key, the player's one-time in-game token, and every answer, and a malicious or compromised proxy could claim any token is valid (and so let someone link any clan member's player, including a Leader's). Point `COC_API_BASE` at a proxy you run yourself if that trust isn't acceptable. Cloudflare and Clash of Clans are trusted the same way.

**Signing in.** *Sign in with Discord* is a link to `GET /api/auth/discord/start`. Starting is **stateless**: it reads and writes nothing in D1 and has no limit to fill up. It creates a random `state` and a random PKCE verifier and puts them, with the page to return to and an expiry 10 minutes ahead, in a `__Host-oauth` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`, `Max-Age` 10 minutes; *Lax* because Discord sends the browser back with a top-level navigation from discord.com), **sealed with AES-256-GCM** (random IV, the cookie name as associated data), so the browser can neither read the verifier nor change anything in it. Then it redirects to Discord with the `S256` challenge and `prompt=none` (no consent screen for someone who approved the app before).

Start only works as a page navigation the user makes on this site (or a typed / bookmarked URL). Browsers send Fetch Metadata headers; if `Sec-Fetch-Site` is present and isn't `same-origin` or `none`, or `Sec-Fetch-Dest` is present and isn't `document`, nothing starts: an `<img>`, iframe, script or `fetch` gets an empty `403`, and a link on another site goes to the account page (`302` to `#/account`), where you press the button yourself. So another site can't start sign-ins in your browser, or loop forced sign-ins. (Browsers too old to send these headers are let through.)

Discord redirects to `GET /api/auth/discord/callback`, which:
- opens the sealed cookie (it must decrypt, be well-formed and be unexpired) and requires the `state` in the URL to equal the sealed one (compared in constant time). Otherwise it answers `400` without calling Discord. A state that doesn't match leaves the cookie alone (only a cookie that can't be used anyway, being missing, forged or expired, is cleared), so a request with someone else's or a made-up state can't cancel your sign-in in progress. So another site can't finish a sign-in in your browser with *its* Discord account (login CSRF), can't cancel yours, and a leaked callback URL is useless;
- reserves the sign-in limits (below), then exchanges the code with the sealed verifier and the configured redirect (Discord rejects a code that was issued for a different challenge), with 8-second timeouts on both Discord calls. **Single use:** Discord's codes work once and only with their verifier, and the callback clears the cookie, so a replayed callback (even with a copied cookie) fails at Discord and signs nothing in;
- if the Discord account is linked to a player: deletes the session this browser sent (whoever's it was), creates a new one and goes back to the page you started from. Only a hash route of this site (`#/...`, checked against a strict pattern, otherwise `#/account`) can be the target, so there is no open redirect;
- if it isn't linked: deletes the session this browser sent and gives a **link ticket**, then shows *Link your player*. The ticket is only a cookie, nothing is written to D1: `__Host-link` (`HttpOnly; Secure; SameSite=Strict; Path=/`, `Max-Age` 10 minutes) holds the Discord id and username, the page to return to, an expiry 10 minutes ahead and a random nonce, **sealed with AES-256-GCM** like the sign-in cookie but under its own derived key and with its own name as associated data, so it can't be read, edited, forged, or swapped with a `__Host-oauth` cookie (or the other way round). `/api/auth/me` reads it to show the link step.

The start and callback are plain `GET` navigations, so the usual CSRF header check can't apply to them; they are safe without it: *start* writes nothing and refuses anything but a page navigation from this site, and the callback needs the state sealed in your own cookie and a code that only works with the verifier that only the Worker can unseal. Failures answer with a fixed, static page (the right status code and a link back to the account page with a fixed reason code); nothing from the URL is ever echoed, and the pages are sent with `Referrer-Policy: no-referrer`. Discord's `error=access_denied` (you cancelled) just goes back to the account page. If Discord answers `prompt=none` with `consent_required`, `interaction_required` or `login_required` instead of showing its consent screen (a first sign-in), the callback starts once more without `prompt`, so you see Discord's normal consent screen; that second attempt never restarts again.

**Linking a player** (`POST /api/auth/link` with the link ticket). The Worker first checks (locally, with no API call) that the tag is on the latest hourly roster, then reserves the rate limits, then looks the player up **live** and requires them to be in `CLAN_TAG`; if that lookup fails, linking stops with `503` before the token is sent, so the token isn't used up. Then the token is checked. A wrong token leaves the ticket usable (copy a fresh token and try again). Then, in one transaction, the player's previous link (if any) and all its sessions are removed and the new link is stored, and the link cookie is cleared.

**Single use without a stored ticket.** A copy of a link cookie (another tab, or one captured somehow) can still be opened until it expires, so it is the link itself that uses the ticket up: before any counter, Clash of Clans call or write, the Worker checks whether the ticket's Discord account is already linked, and if so answers `409` and clears the cookie. So once a ticket has linked, replaying it can't link a second player or move anything, and the replay doesn't use up anyone's in-game token. Two requests racing with the same ticket can't both win either: the insert is guarded by the one-link-per-Discord-account and one-link-per-player constraints, and a player's old link is only removed if it belongs to a *different* Discord account, so the loser gets `409` and changes nothing. Every link, and every move, still needs a fresh in-game token that Clash of Clans accepts right then. The only way a ticket can link again is if you unlink within its 10 minutes, and then only for the same Discord account that Discord just proved, with a fresh token, which is no more than signing in again would allow. *Sign out* (or *Cancel* on the link step) clears the cookie; there is nothing to delete on the server.
- **One player per Discord account.** A Discord account that is already linked can't link a second player (`409`): unlink first.
- **One Discord account per player.** If the player was linked to another Discord account, the link **moves** to the new one: the in-game token just proved the player is theirs. The old Discord account's sessions end at once, and the answer says the link was moved. Whoever lost the link can only get it back with that player's in-game token.

**Sessions** are 32 random bytes in a `__Host-session` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`), so page scripts can't read it. *Lax* means browsers also send it on top-level `GET` navigations from other sites (never on their forms, `fetch`es, images or frames). The Discord callback is such a navigation, and it has to see the session this browser already has, to replace or end it. Nothing reachable that way changes anything: writes need the checks under *Cross-site requests*, and the signed-in `GET` answers (`/api/auth/me`, `/api/war-plans...`) are JSON with `Cache-Control: no-store`, `nosniff`, `Cross-Origin-Resource-Policy: same-origin` and a deny-all CSP, so another site can neither read nor embed them. Only its SHA-256 is stored. They expire after 30 days without use (at most 90 days in total). Each link has a random id and every session belongs to it, so **unlinking, re-linking or a moved link ends every session of the old link**, even one being created at that moment. *Sign out* deletes this session, *Sign out everywhere* all sessions of your account (the link stays; one trip to Discord signs you in again), and *Unlink Discord* removes the link, all its sessions and the cached role (to come back you link a player again with a fresh API token). War plans you saved keep your in-game name and tag as the last person who saved them. An account keeps at most its 10 newest sessions. Signing in again deletes the session the browser sent (whoever's it is) before creating a new one, so a browser never piles up sessions, and since other sites can't start sign-ins (above), they can't force the repeated sign-ins that would push your other devices out of those 10.

**New accounts wait.** Changing a war plan (or the default rules) is refused with `403` until an hour after the Discord account was linked to its player and a successful sync has finished since, and only wars whose preparation day started after the link may be changed (see [War plan](#war-plan)). The link time (`discord_links.created`) is set on every new link, so moving a player to another Discord account starts the wait again.

**Roles are always current.** A session only says *who* you are, never what you may do. Every check looks up the player's role right now: live from the Clash of Clans API (a successful answer is reused for at most 5 minutes), and the hourly roster snapshot clears that cache for anyone whose role changed. Someone who is demoted or leaves the clan loses access within 5 minutes, and immediately once the hourly job has seen it. If the live lookup fails (error or no answer within 8 seconds), **Leader and Co-Leader access fails closed**: `requireRole` answers `503 Can't confirm your role with Clash of Clans right now` and never takes a privileged role from older data. Only non-privileged roles (Elder, Member) may then come from the roster snapshot, if it is less than 2 days old. A failed lookup is remembered for 60 seconds, so an outage doesn't mean one API call per request. The cache (`role_cache`: tag, in-game name, role, time checked) only holds linked players and the player being linked (failed lookups only for linked players). *Unlink* deletes the player's entry, and the hourly job deletes entries more than 5 minutes old, so nothing stays more than about an hour after it was last checked.

**Cross-site requests.** Every state-changing request (link, sign out, sign out everywhere, unlink, saving war plans, syncing) must come from the site's own origin (`Origin` header) and carry `X-Requested-With: fetch`, which a form on another site can't send. This, not `SameSite`, is what protects them. Every other route answers only `GET` (other methods get `405`). Apart from bookkeeping (refreshing a session's expiry at most hourly, the role cache), the only `GET`s with an effect are the Discord start and callback described above.

**Limits.** Counters live in D1 per 15-minute window, keyed by IP range (`CF-Connecting-IP`; IPv4 by address, IPv6 by its /64, since one subscriber normally has a whole /64) or by Discord account. Keys are **HMAC-SHA256** under the derived key (see the top of this section), so no raw IPs or Discord ids are kept, and the table can't be turned back into IPs by hashing every possible address. Each attempt is **reserved before** the work it protects, with one atomic `UPSERT` on a counter row, so a burst of parallel requests can't get past a limit. A refused attempt writes nothing.

| What | Limit | Over the limit |
|---|---|---|
| Starting a Discord sign-in | none (stateless, no D1 access) | n/a |
| Finished Discord sign-ins (callbacks with a valid state, counted before Discord is called) | 20 per IP range per 15 minutes | `429` page |
| Finished Discord sign-ins per Discord account | 10 per 15 minutes | `429` page |
| Player checks when linking (each calls Clash of Clans) | 10 per IP range per 15 minutes | `429` |
| Player checks per Discord account (whichever link cookie they come with; signing in again doesn't reset it) | 5 per 15 minutes; the failed check that reaches 5 also clears the link cookie (`401`, sign in with Discord again) | `429` |
| Player checks, whole site (protects the API key) | 60 per 15 minutes | `503` "Try again shortly" |

Over-limit answers carry `Retry-After` (sign-in pages send you back to the account page with a message). There is no per-player limit on token checks: a wrong token can't be guessed (the game makes a new random one after each use), so other people's junk tokens can never block the right one. The per-account limit means one Discord account can use at most 5 of the 60 site-wide checks in a window, so blocking linking for everyone takes a dozen Discord accounts.

The site-wide budget for player checks is deliberate: it keeps a flood of requests (from any number of IPs) from using up the CoC API key's quota. Sign-ins deliberately have **no** site-wide limit, because anyone able to fill one could block every sign-in. The D1 cost: starting a sign-in costs nothing; a callback costs one counter write before Discord is called, and a finished sign-in up to four more (the per-account counter, the new session, the session it replaces, the session over the cap of 10; an unlinked account gets only the counter, since its link ticket is a cookie). That is at most about 2,000 callbacks a day per IP range, and at most 960 finished sign-ins a day per Discord account. Player checks cost three counter writes each (plus the cached role), with at most about 5,800 a day site-wide. D1's free plan has 100,000 writes a day, shared with your other Workers; the hourly collection uses about 5,000. Signed-in page views cost no extra writes except a session refresh at most once an hour and the cached role check.

**Known limitations.** Rate-limit windows are fixed 15-minute blocks, so up to twice a limit can be used across a window boundary. Sign-in limits are per IP range, so a flood of callbacks spread over many IP ranges (many IPv6 /64s are cheap) costs one D1 write per request (up to 20 per range per 15 minutes) with no site-wide ceiling. If that's a concern, add a Cloudflare rate-limiting rule (dashboard > **Security > WAF > Rate limiting rules**) for `/api/auth/discord/callback`. Discord's access token isn't revoked after use (it expires on Discord's side; revoking would be another call per sign-in). Someone with your Discord account can sign in as your player until you unlink it, or until you link the player to another Discord account with a fresh in-game token, which ends their sessions.

**What the site reveals.** Whether a player is linked is never shown to anyone who hasn't just proven ownership of that player with its in-game token. The account page shows your own Discord user name.

**Upgrading.** From the email + password version: the Worker drops the old `users`, `sessions` and `verify_tickets` tables (no emails or password hashes are kept) and creates `discord_links`, `auth_sessions`, `auth_limits` and `role_cache`. Everyone signs in again with Discord and links their player once. From the first Discord version: the `oauth_states` table (sign-ins in progress, now kept in the sealed cookie) is dropped, so a sign-in that was in progress during the update has to be started again; rate-limit counters start afresh under the new keys (old ones expire with the hourly cleanup). From the versions that stored link tickets: the `link_tickets` table is dropped (tickets are now the sealed `__Host-link` cookie), so someone who was halfway through linking during the update signs in with Discord again. These `DROP TABLE IF EXISTS` statements run on each isolate's first request, which does nothing once the tables are gone. The dropped names are never used again, so this can't touch new data. While an update rolls out, an instance still running the old code may fail a sign-in for a few seconds.

**Headers and hardening.** Everything under `/api/auth/` is sent with `Cache-Control: no-store`, and all API responses carry `nosniff`, `frame-ancestors 'none'`, a deny-all CSP, `Referrer-Policy`, `Permissions-Policy` and HSTS. Static files get theirs from [`public/_headers`](public/_headers): a CSP that allows scripts only from the site and the exact Chart.js / Excel / PDF files on cdnjs (no inline scripts), plus the same framing, sniffing and referrer protections. Discord needs no CSP exception: the site only *navigates* to it (via the Worker's redirect), it never loads anything from it. If you change a CDN script URL in `index.html` or `js/export.js`, update `_headers` too. Request bodies are limited to 4 KB of JSON, all D1 queries use bound parameters, every Clash of Clans and Discord request times out after 8 seconds, and expired sessions, rate-limit counters and cached roles are deleted by the hourly job (so up to about an hour after they stop working).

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
| `GET /api/clan-games` | `{ seasons: [{ season, start, end, lastChange, players: [{ tag, name, townHall, startValue, startAt, value, valueAt, inClan }] }] }`: the last 12 Clan Games, newest first. `start` is when the first points were seen, `end` (null while they run) when the last ones were. Points are `value - startValue` |
| `GET /api/status` | The last collection: start/finish times and each step's `ok` or `error: <short reason>`, plus `nextSyncAt` (when the next sync is allowed, `null` if it is now) |
| `POST /api/sync` | The header's sync button: starts a full collection in the background (`202 { startedAt, nextSyncAt }`). At most once every 15 minutes for the whole site, and not within 15 minutes of the last successful collection: otherwise `429 { error, nextSyncAt }` with `Retry-After`. Anyone can use it (no sign-in); same-origin `X-Requested-With: fetch` required |
| `GET /api/war-plans` | All saved war plans by war id, plus the clan's default rules. Signed-in clan members only (`401` signed out, `403` not in the clan) |
| `GET /api/war-plans/:id` | One war's plan (`null` if none is saved) and the default rules. Signed-in clan members only |
| `PUT /api/war-plans/:id` | Save a regular war's plan: `{ strategy: "mirror" \| "custom", optedOut: [tag], assignments: { memberTag: [enemyTag] }, rules: { openHoursLeft, cleanupSecondAttackOnly }, expectedUpdatedAt }`. Signed-in Leaders and Co-Leaders only, and only the Leader once the war has ended; every tag must be in that war, each enemy base can be assigned once. `expectedUpdatedAt` is the `updatedAt` of the plan you loaded (`null` if there was none); if someone saved since, the answer is `409`. Returns the plan with `updatedAt` and `updatedBy: { tag, name }` |
| `PUT /api/war-plans/defaults` | Save the default rules: `{ rules: { ... } }`. Leaders and Co-Leaders only. Wars that have already ended keep the rules they had |
| `GET /api/blacklist` | Blacklist entries and alerts. Signed-in Leaders and Co-Leaders only |
| `GET /api/blacklist/lookup/:tag` | Who a tag is (name, Town Hall, clan), from the Clash of Clans API, cached and rate-limited. Leaders and Co-Leaders only |
| `PUT /api/blacklist/:tag` | Add or edit an entry with its reason. Leaders and Co-Leaders only |
| `DELETE /api/blacklist/:tag` | Remove an entry. Leaders and Co-Leaders only |
| `POST /api/blacklist/alerts/:id/handled` | Mark an alert handled (clears it for everyone). Leaders and Co-Leaders only |
| `GET /api/auth/me` | `{ user: { tag, name, role }, discordUsername, signIn }` for the signed-in user (current role), or `{ user: null, signIn, link? }`: `signIn` is `false` when Discord sign-in isn't set up; `link: { discordUsername, expiresIn }` while a Discord sign-in waits for a player to be linked. Never cached |
| `GET /api/auth/discord/start?return=#/route` | Browser navigation: `302` to Discord (state + PKCE, `identify` scope, sealed `__Host-oauth` cookie; nothing stored). `503` page when sign-in isn't set up; empty `403` for non-navigation requests (`Sec-Fetch-Dest` other than `document`), `302` to `#/account` for navigations from other sites |
| `GET /api/auth/discord/callback` | Discord's redirect target: signs in (`302` back to the `return` route), starts the link step (`302` to `#/account`), or, after a refused `prompt=none`, `302` back to Discord's consent screen once. `400` page for a missing, forged, expired or mismatched state, `429` page over the sign-in limits, `502`/`504` when Discord fails (including a replayed code) |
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
scripts/     demo-seed.mjs: demo data ("Seeded Clan") for the local database (npm run demo)
demo-images/ README screenshots (demo data)
wrangler.toml Worker name, clan tag, cron schedule, D1 binding
```
