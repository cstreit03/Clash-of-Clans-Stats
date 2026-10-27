# Multi-clan plan

_Draft, October 27, 2026_

Turn the single-clan dashboard into one hosted site any clan can join for free, paid for by donations and one unobtrusive ad slot. Cloudflare keeps serving the site; a small fixed-IP server makes the Clash of Clans API calls.

## Ground rules

The site stays free: Supercell's [Fan Content Policy](https://supercell.com/en/fan-content-policy/) bans charging "a fee of any kind (including in-app functionalities)" without their written approval.

| Allowed | Not allowed without Supercell's approval |
| --- | --- |
| Ads that follow the ad network's rules | Selling the software or access to it |
| Donations with no perks attached | Paid subscriptions or premium features |
| Coaching, including selling base layouts | Domains or accounts using Supercell trademarks or game names |

- Every page keeps the notice "This material is unofficial and is not endorsed by Supercell."
- The brand name avoids "Clash of Clans", "Supercell" and their logos.
- Read the Clash of Clans API terms at developer.clashofclans.com before launch; they couldn't be checked for this plan.
- License: AGPL, so other clans can self-host, but nobody can run a closed copy as a competing service.

## Architecture

Cloudflare serves every clan; only the collector server talks to Clash of Clans.

```mermaid
flowchart LR
    users["Clan members<br/>site/c/&lt;clan tag&gt;<br/>Leaders edit plans"]
    subgraph cf["Cloudflare (paid Workers plan)"]
        worker["Worker<br/>site, API, Discord sign-in<br/>checks clan + role per request"]
        db[("D1 database<br/>every table keyed by clan tag")]
        worker <--> db
    end
    collector["Collector server<br/>fixed IP, ~$5/month<br/>calls Clash with our key"]
    coc["Clash of Clans API<br/>allows only our server's IP"]
    discord["Discord<br/>sign-in (identify only)"]
    users -->|pages, data| worker
    collector <-->|signed sync: clans due, results| worker
    collector -->|all API calls| coc
    worker -->|OAuth| discord
```

- **Cloudflare** keeps the site, the JSON API, sign-in and the database.
- **The collector** asks the Worker which clans are due, calls the Clash API with our own key (no RoyaleAPI proxy), and posts results to a signed ingest endpoint on the Worker. It also runs the in-game token checks and live role lookups for sign-in, so nothing depends on the proxy.

## Signing up a clan

Only a current Leader or Co-Leader can register a clan, and a public war log is required for war features. There's no minimum number of wars.

1. Sign in with Discord and link your player with the in-game API token (as today).
2. The site reads your clan and role live. Leaders and Co-Leaders see **Register this clan**; one registration per clan.
3. The site checks the war log. If it's private, it explains how to make it public (the API refuses `/currentwar` otherwise). Members, donations and raids still work without it.
4. The clan gets its own address, `site/c/<clan tag>`. Collection starts within the hour.

**Why no minimum wars:** a public war log returns the last ~30 wars, so predictions work on day one. Show a "still learning" note until 10 wars are tracked instead of blocking sign-up.

**Upkeep**

- The war log is re-checked hourly; a banner shows if it goes private.
- If the registering leader leaves or is demoted, any current Leader or Co-Leader can take over.
- Collection pauses after 30 days with no visits and no wars, and resumes on the next visit.
- A Leader can delete all of the clan's data.

## Data model

Every clan's data gets a clan tag column, and every query filters on it, so clans never see each other's data.

| Table | Change |
| --- | --- |
| `clans` (new) | Tag, name, status (active / paused / deleted), registered by, war-log state, last visit |
| `wars`, `warlog`, `clan_daily`, `member_daily`, `raids`, `cwl_groups` | Add `clan_tag`; key and index on it |
| `war_plans` | Key on clan tag + war id |
| `discord_links`, `auth_sessions`, `role_cache` | Unchanged; a player's clan is read live, so moving clans works |

- The Worker resolves the clan from the address (`/c/<tag>`) and passes it to every query.
- Role checks compare the signed-in player's live clan with the page's clan: being a Leader of one clan grants nothing in another.
- Today's clan migrates in place by filling `clan_tag` with its tag.

## Collection and scale

The bottleneck is the Clash API, not Cloudflare: API keys only work from fixed IP addresses, and Cloudflare Workers don't have one.

- **Spread the hour:** each clan gets a fixed minute (from its tag), so 1,000 clans become ~17 a minute rather than 1,000 on the hour.
- **Deadlines:** the 5-minute refresh around war ends stays, run by the collector from each clan's stored end times.
- **Back-off:** Supercell doesn't publish a per-key rate limit, so the collector backs off on a 429 and can use a second key if needed.

| Clans | API calls a day | Average rate |
| --- | --- | --- |
| 10 | ~1,300 | well under 1 a second |
| 100 | ~13,000 | under 1 a second |
| 1,000 | ~130,000 | ~1.5 a second |

About 130 calls per clan per day: ~5 an hour, ~20 around each war end, and about 8 more an hour in CWL week. Cloudflare's paid Workers plan includes about 10 million requests and 25 billion database row reads a month.

## Ads and donations

Start with a donation link; add one fixed ad slot once traffic justifies it.

**Ad rules**

- One small, fixed-size slot per page, at the bottom of the overview and report lists.
- Never inside the war plan editor, forms, the war line-up or sign-in pages.
- No pop-ups, interstitials, auto-playing video or sticky overlays.
- The slot keeps its size while loading, so the page doesn't jump.

| Ad network | Fit | Catch |
| --- | --- | --- |
| Google AdSense (one display unit) | Best pay for a gaming audience | Needs a cookie-consent banner for EU visitors; the privacy page and security headers must allow Google's scripts |
| Carbon Ads / EthicalAds | One tasteful ad, no tracking | Built for developer audiences; may not accept or pay well for a gaming site |

**Donations:** a "Support this site" link (Ko-fi or Patreon) in the footer and on the account page. Per Supercell's policy it unlocks nothing: no badges, no extra features.

## Costs

Roughly $11 a month up to a few hundred clans, rising to about $25–30 at 1,000 clans after a year of history (estimates, US dollars).

| Monthly cost | 10 clans | 100 clans | 1,000 clans |
| --- | --- | --- | --- |
| Cloudflare Workers paid plan (site, API, database) | $5 | $5 | $5 |
| Extra database storage (over the 5 GB included) | $0 | $0 | ~$15 after year one |
| Collector server with fixed IP | $5 | $5 | $5–10 |
| Domain | ~$1 | ~$1 | ~$1 |
| **Total** | **~$11** | **~$11** | **~$25–30** |

- Storage estimate: ~25 MB per clan per year, mostly daily roster snapshots and war data.
- A single Cloudflare D1 database holds at most 10 GB. Around 400 clans' first year, either split clans across several databases or trim old snapshots (daily for 90 days, then weekly).
- The paid plan keeps this site from using the free allowance your other Workers share.

## Phases

Each phase ships on its own and can be stopped after.

```mermaid
flowchart LR
    p1["1. Multi-clan core<br/>clan tag on every table<br/>/c/&lt;tag&gt; addresses<br/>per-clan role checks"]
    p2["2. Collector server<br/>fixed IP, own API key<br/>signed sync with Worker<br/>proxy retired"]
    p3["3. Clan sign-up<br/>Register this clan<br/>war-log check, take-over<br/>pause + delete data"]
    p4["4. Funding<br/>donation link<br/>one ad slot + consent<br/>privacy page update"]
    p1 --> p2 --> p3 --> p4
```

| Phase | Ships | Done when |
| --- | --- | --- |
| 1. Multi-clan core | Clan tag on every table, `/c/<tag>` addresses, per-clan role checks, today's clan migrated | Two test clans run side by side and cross-clan reads are refused in tests |
| 2. Collector server | Fixed-IP server with our own key, signed sync with the Worker, proxy retired | A week of collection with no gaps for the test clans |
| 3. Clan sign-up | Register this clan, war-log check, take-over, pausing, data deletion | A clan outside ours registers on its own end to end |
| 4. Funding | Donation link, then one ad slot with consent banner and privacy update | Donation link live; ad slot only once there's steady traffic |

## Risks and open questions

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Clash API terms restrict commercial use or ads | Could block monetisation | Read the terms before launch; ask Supercell if unclear |
| API key throttled or revoked | Collection stops for every clan | Back off on 429, spread load, keep a second key ready |
| Collector server goes down | No new data until it's back | Health check from the Worker; status page shows last collection per clan |
| One clan's data leaks to another | Loss of trust | Clan tag on every query; tests that try cross-clan reads |
| Costs grow faster than donations | Running at a loss | Pause inactive clans, trim old snapshots, add ads once traffic is real |

**Open questions**

- [ ] What do the Clash of Clans API terms say about ads and data sharing?
- [ ] A product name and domain that avoid Supercell trademarks.
- [ ] Discord sign-in only, or also a sign-in for clans that don't use Discord?
- [ ] Can anyone view a registered clan's public stats, or only its members?
- [ ] Cap the beta at a number of clans (for example the first 25)?

## Sources

- [Supercell Fan Content Policy](https://supercell.com/en/fan-content-policy/)
- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
