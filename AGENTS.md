# AGENTS.md

A private index page that links to every web app on the owner's subdomains and finds new ones by itself. Cloudflare
Pages with Pages Functions; no framework and no dependencies.

## Status (as of 2027-01-01)

- **Unified search** (`src/search/`, `/mcp`, `/search`): federated `search_all` and `list_sources` MCP tools with bearer and
  OAuth 2.1. Design, secret names, privacy decisions and limits: `README.md` -> Search. Live state and gaps: "Where work picks
  up next". Live since 2027-01-01 (`5dd4396`, PR 5). Checked from outside: `/`, `/search`, `/api/search`, `/oauth/authorize` and
  every `pages.dev` path give a 302 to Access; `/mcp` without a token gives 401 with `resource_metadata`; the discovery
  documents, `/oauth/token` and `/oauth/register` answer. OAuth was tested end to end in unit tests only.
- **Installed on devices** (2027-01-01): a section for phone and TV apps with no hostname, from the `INSTALL_APPS` variable
  (`src/installable.js`). They have no health dot and are never sent to `/api/health`, and search does not cover them.
- **Connect on the page** (2027-01-01): "Connect MCP" on the index opens the source list on `/search`, where a source's bearer
  token is pasted, tried, and saved encrypted in D1 (`src/search/tokens.js`, `/api/connect`, secret `TOKEN_KEY`). Details:
  `README.md` -> Adding a source. Used by the owner for 16 sources.
- Phase 1 (`5fe5a7f`, `f86f67c`), Dashboards / MCP only split (`7f24831`), and MCP marks with 7-day AI app names
  (`8d72d8d`) are live.
- UI redesign shipped (`e5210f1`): modern launchpad card grid, neutral slate light/dark palette (`prefers-color-scheme`),
  top bar with live app/MCP counts and Refresh button, instant search (`/` to focus, `Esc` to clear, `Enter` opens a
  single matching dashboard), dynamic filter chips (`All`, `MCP`, active AI apps), color-coded `MCP` / `Claude` /
  `Gemini` / `Meta Muse` badges, one-click Copy `/mcp` URL buttons on every MCP-enabled card, styled warning/error
  callouts, refreshed `public/icon.svg`, and `public/manifest.webmanifest` + `theme-color` tags for iPad Safari.
- Custom entry names shipped and deployed (`d9aa716`): inline rename/reset on every card backed by Cloudflare KV
  (`NAMES` binding to KV namespace `index-names`, key `custom-names`) and `functions/api/names.js`
  (`PUT`/`DELETE /api/names`, protected by the existing whole-host Access app plus `X-Requested-With: fetch` check).
  Removed the obsolete `"Add /mcp to connect an AI app."` note from the Dashboards header.
- MCP-only cards now match Dashboards cards (`1b5ca67`): show the subdomain instead of the full `<host>/mcp` address,
  use the same `.grid` sizing, `MCP` + AI app badges, and `/mcp` copy button (with no link).
- Live dashboard + MCP health checks shipped and verified live (`18a0e4e`): `functions/api/health.js` + `src/health.js`
  (`POST /api/health`, protected by the existing whole-host Access app plus `X-Requested-With: fetch`, host-validated
  via `isValidHost`), probed asynchronously by `public/app.js` after render. Every card shows a status dot (green `Up`,
  red `Down`, or hollow slate ring `Behind Cloudflare Access`); Dashboard+MCP cards also show an independent MCP status
  dot inside the `MCP` badge. When any app is down, a dynamic `Down (N)` filter chip and top-bar down count appear.
  Cloudflare Access Service Token (`index-health-check` via reusable Service Auth policy `Index health check`) is
  attached to all 15 whole-host private dashboard Access apps (two newest added 2026-12-30) and configured in Pages
  production secrets (`CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`), so both public and Access-protected dashboards
  get real origin checks.
- CSP in `src/handle.js` permits `script-src 'self'`, `manifest-src 'self'`, and `connect-src 'self'` (no inline
  scripts); `public/app.js` is cache-busted with `?v=<build>` so deploys never serve stale JS.
- Analytics retry (`0cd3527`, deployed 2026-12-30): a failed AI app query is tried once more before the page shows the "did not say which AI
  apps" note. Likely cause of the note the owner saw: a cold query measured 4.3 seconds against the 5 second limit, and
  repeats took about 0.3 seconds. The original error was not captured, so the cause is inferred.
- Watchdog cron Worker (`workers/watchdog/`) (merged `f4c4f34`, auto-deploy `7379fc3`): standalone Cloudflare Worker
  on `*/5 * * * *` reusing `src/discover.js` (`listAll`, `hostsFromDns`, `mcpHostsFromAccess`, `namesFromAccess`,
  `parseMcpOnly`) and `src/health.js` (`checkMcp`, `checkDashboard` with 10s per-target timeout, bounded to 6 concurrent
  probes). Persists failure/alert state in KV (`WATCHDOG_KV` binding, key `watchdog:state`, isolated from `custom-names`),
  alerts via `EMAIL` (`send_email`) from `watchdog@alerts.nickweseman.com` to secret `ALERT_TO_EMAIL` after 3 consecutive
  failures, groups simultaneous outages into one email, suppresses re-alerts to once per 24h, sends one recovery email
  with downtime duration, and logs Access-only hosts as `unmonitorable` without alerting unless Service Token secrets
  are configured. Live since 2026-12-30: Workers Builds auto-deploys on push to `master`, `WATCHDOG_KV` and `EMAIL` are
  bound in Cloudflare (`id` intentionally omitted from public `workers/watchdog/wrangler.jsonc`), all required secrets
  are set (`CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `SITE_HOST`, `ALERT_TO_EMAIL`, `MCP_ONLY`), and production
  `*/5` cron ticks succeed (first verified run `2026-12-30T18:21:02Z`: `watchdog_run`, 17 hosts, 16 up, 0 down,
  1 unmonitorable). KV persistence across ticks, 3-failure alert, recovery email, and DNS-removal pruning are proven by
  synthetic end-to-end tests through `workers/watchdog/index.js` `scheduled()`. **Not verified:** real inbox delivery
  from a temporary live DNS record (synthetic test only).
- Tests: 89 pass (`npm test` — 31 index, 45 search and MCP, 13 watchdog); `npm run build` succeeds.
- Verified 2026-12-28 (unit tests): dashboard up/down/timeout/Access-redirect classification, Service Token header
  forwarding (never leaking `CF_API_TOKEN`), unauthenticated MCP `401 Bearer` vs `502`/timeout health checks, and
  `/api/health` host/CSRF validation.
- Verified 2026-12-28 (live): owner confirmed deployed health checks (public + Access-protected dashboards via Service
  Token and MCP checks) look good on the live site after redeploy (`d3858e75`).
- Verified 2026-12-30 (live): owner confirmed the index looks right after the deploy and after the policy was attached to
  the two newest private dashboards, which the index had listed by itself.
- Not verified: live inline rename/reset in iPad Safari (light/dark mode), and the retry against a real analytics timeout
  (unit test only).

## Where work picks up next

0. Search: the owner connected 16 sources on the page (2027-01-01). `search_items` (Maker-Checker), `search_backups` (backups)
   and `search_games` (Kill Games) were added in their own repos and need no adapter. Kill Games goes live when its PC pulls it.
   Next is the owner's choice of what each source should add to search. Mind the limit of 46 requests per search: one wide
   search tool per MCP costs less than more calls from here. Not tested: Gemini or any other real OAuth client.
   First live searches with this site's own token (2027-01-01, three queries): results came from 5 real sources, in 1.2 to 3.5
   seconds. The mail source failed every time (its own tools return an error, outside search too). The transactions and
   documents sources sometimes passed the 3 second limit, and were labeled as not searched or partial.
   Added 2027-01-01 with the owner's OK: accounts, recurring, rules, budgets and goals (`transactions`); claims (`purchases`);
   findings (`recurring`); gyms (`workouts`); saved meals (`foods`); text inside files (`documents`); cart plan (`groceries`);
   a `network` adapter. The owner said to leave the task source alone and to ignore the mail source for now: it only works while
   Outlook is open on its PC.
   Added 2027-01-01 in the sources' own repos, with the owner's OK, and read here through `ownSearch` in `src/search/adapters.js`:
   live: `search_vehicles` (with every fill-up), `search_workouts` (any age), and a saved text index behind `find_documents`.
   Pushed, but not running until the home PC pulls and restarts each app: `search_monarch`, `search_network`,
   `search_food_log`, `search_prices`, `search_games`. Until then the old calls are used, and "Check all now" picks up the new ones.
   **Waiting on the owner (away as of 2027-01-01; do not chase):** on the home PC, `git pull` in those five apps' folders and
   restart each as its own AGENTS.md says, then press "Check all now" on `/search`. Nothing is broken meanwhile.
   Next: after that, run a live search for each (none of these has been searched live through this site yet).
1. Both the index page and `index-watchdog` Worker are live and auto-deploy on push to `master`. Optional watchdog
   follow-ups if wanted later: run the optional live DNS test alert in `README.md` to confirm inbox delivery directly,
   or add `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` secrets to `index-watchdog` to monitor the remaining
   Access-only host instead of logging it under `unmonitorable`.
2. All index page features are live and verified on desktop. If any follow-up is wanted later, verify iPad Safari
   (light/dark mode, inline rename/reset, health dots) or add new features as requested. Every new private
   Access-protected dashboard needs the reusable `Index health check` Service Auth policy alongside `Nick only`, or its
   dot stays a hollow ring. Since 2026-12-30 the owner's global agent rules tell the agent building the app to attach it.
   If a new app still shows a hollow ring, check that policy first.

## Layout

- `functions/index.js`: the `/` route.
- `functions/api/names.js`: `PUT`/`DELETE /api/names` for saving and resetting custom entry names in KV.
- `functions/api/health.js`: `POST /api/health` for async dashboard and MCP health checks.
- `src/concurrency.js`: shared bounded concurrency helper (`MAX_CONCURRENT_PROBES = 6`) for Workers' 6-connection limit.
- `src/handle.js`: response, headers and the error path.
- `src/discover.js`: reads DNS, Access apps, and KV custom names, filters hostnames, picks names, detects MCP.
- `src/installable.js`: reads `INSTALL_APPS`.
- `src/names.js`: KV read/write and validation for custom entry names.
- `src/health.js`: dashboard (`GET /`) and MCP (`POST /mcp` without bearer token) health probes with optional Access Service Token support.
- `src/llms.js`: which AI apps used each MCP, from Cloudflare's request analytics.
- `src/page.js`: the HTML and CSS (modern launchpad card grid, health dots, inline rename form, badges, toolbar, alerts, error view).
- `scripts/build.mjs`: writes the git-ignored `src/build.generated.js` (footer commit).
- `public/`: static files (`app.js` for search/filtering/copy/rename/health polling, `icon.svg`, `manifest.webmanifest`).
- `workers/watchdog/`: standalone cron Worker (`index.js`, `watchdog.js`, `wrangler.jsonc`) reusing `src/discover.js` and `src/health.js`.
- `src/search/`: `query.js` (terms, filters), `adapters.js` (declarative configs, read-only gate), `normalize.js` (answers to
  records, ranking), `mcp-client.js`, `engine.js` (registry and fan-out), `format.js` (agent text), `mcp-server.js`, `oauth.js`,
  `access.js` (checks the Access signature), `web.js` (debug page).
- `functions/mcp.js`, `functions/oauth/*`, `functions/.well-known/[[route]].js`, `functions/search.js`,
  `functions/api/search.js`, `functions/api/sources.js`, `functions/api/connect.js`: their routes. `public/search.js`: the debug page's script.
- `scripts/connect-sources.mjs`: stores source tokens from the clipboard.
- `tests/support/`: invented MCP servers and the local demo server.
- `README.md`: project overview, watchdog unmonitorable-host documentation, how pushes deploy, and the test-alert guide.
- `tests/`: invented data on `example.com` (`index.test.js`, `watchdog.test.js`).

## How discovery works

- DNS decides what is listed. Custom names, Access names, and page titles only affect labels, so a failure there cannot
  drop a site.
- To list a new app: give it a proxied DNS record, which a Pages custom domain or a tunnel route does already.
- To rename an entry: click the pencil icon on its card (saved in KV `NAMES`, overrides Access/title/subdomain, preserves
  exact casing; Reset reverts to the detected name). Without `NAMES` bound, edit buttons are hidden and Access app name
  or page `<title>` is used.
- A new app is listed under Dashboards. If it only serves MCP, add its subdomain to `MCP_ONLY` and redeploy.
- An Access app only names a host if it covers the whole host, so `/mcp` and OAuth apps are ignored.

## How MCP and AI apps are found

- An app has MCP if an Access app covers its `/mcp` path, or if an unauthenticated `POST /mcp` gets a 401 Bearer challenge.
  The first still works while an app is offline; the second finds public apps that have no Access app for `/mcp`.
- AI apps are recognized by user agent (`Claude*`, `Google`, `Muse*`) on `/mcp` calls that succeeded. This covers both token
  and OAuth clients. To add one, extend `LLMS` in `src/llms.js`.
- It shows use, not configuration: a connected AI app that is idle for 7 days drops off, and a removed one lingers up to 7 days.
  The free plan allows one day per query and keeps about a week, so the query has one field per day.
- An AI app that sends a generic user agent (such as `python-httpx`) cannot be told apart from a script, so it is not shown.
- The `POST /mcp` check carries no token or body and is skipped when Access already shows MCP. A site that does not answer
  within 2.5 seconds, and has no Access app for `/mcp`, is shown without the mark for that page load.
- If the analytics query fails twice (5 second limit each, so up to 10 seconds of waiting), the page still lists every
  app, with a note in place of the AI app names.

## Rules (do not regress)

- The page names private apps. Access must cover the custom domain, the `pages.dev` host and `*.pages.dev`.
- Never commit app names, hostnames, account or zone IDs, or the token. They live in Pages environment variables.
- Send the API token only to `api.cloudflare.com`, never to a listed site.
- A DNS read failure is a 502 with a message, not an empty list.
- Search is read-only: every source call goes through `isReadTool`. Never store or log results or queries.
- Source tokens are saved only encrypted, never logged or returned, and sent only to an address from discovery.
- Adapters match tool names, never hostnames. Every discovered source is in every answer with a status.
- Only `/mcp`, `/oauth/token`, `/oauth/register` and `/.well-known/oauth-*` on the custom domain bypass Access.
- Keep a search under 50 outgoing requests (Workers Free); the widest one uses 46 until the sources' own searches are live, and keep `functions/` free of a root catch-all.

## Deploying

A push to `master` is the whole deploy: Pages for the index, Workers Builds for `index-watchdog`. Rollback: `git revert`
and push to `master` (or roll back to a previous deployment/version in Cloudflare). Never list a deploy command as a
step for the owner. Details and secret names: `README.md` -> Deploying.

## Environment

- Pages project: build `npm run build`, output `public`, production branch `master`, preview deployments off.
- Production variables: `SITE_HOST`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `MCP_ONLY` (comma-separated subdomains), `INSTALL_APPS` (JSON), the secret
  `CF_API_TOKEN`, KV namespace binding `NAMES` (for custom entry names), and Access Service Token secrets
  `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` (token `index-health-check`, reusable Service Auth policy
  `Index health check` attached to whole-host private dashboard Access apps).
- The token is account-owned and named "Index page (read-only)", with no expiry. Permissions: DNS Read and Analytics Read on
  the zone, and Access: Apps and Policies Read on the account.
- To change its permissions: Manage Account → Account API Tokens (not the profile's API tokens page), then edit the existing
  policy for the zone. In a new policy, zone permissions such as Zone Analytics only appear after switching "Entire Account"
  to "Specified Domains". Save the token at the end. Its value does not change, so no secret update or redeploy is needed.
- Search adds the D1 binding `DB` (`index-search`), variables `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, and the secrets
  `TOKEN_KEY`, `MCP_BEARER_TOKEN_HASH` and optionally `MCP_TOKEN_*`. Access apps "Index (MCP)" and "Index (OAuth)" use the `AI bypass` policy.
- The Access app "Index" uses the reusable Nick only policy, One-time PIN and a 1-month session.
- GitHub CLI is not installed on the laptop. The repo was created through the GitHub API with Git's saved login.
- To rotate the token: roll it under Manage Account → Account API Tokens, update the Pages secret, then redeploy.
- The page reads the DNS API on every load; there is no cache.
- Do not look up a new hostname before its DNS record exists: the home router caches the "does not exist" answer, and
  the site then looks down at home while public DNS is already right.

## Known issue outside this repo

- 2026-12-28: one listed app does not open from Edge on the owner's iPhone ("can't reach this page" after the PIN). It
  works in Edge on the PC and in iOS Safari, and the link here is correct.
- Evidence, from Cloudflare's request analytics: the phone's `/cdn-cgi/access/authorized` request never reached Cloudflare,
  while its `/sw.js` and `/index.html` requests got a 302 to Access. For another app the same step arrived and worked.
- Likely cause (inferred): an old service worker for that app intercepts the Access return step and cannot update itself
  from behind the login. That app's current code already excludes `/cdn-cgi/`.
- Untested fix: clear "Cookies and site data" in that browser. The owner uses Safari instead. Nothing was changed.

## Decided: do not raise again

- Public index — rejected 2026-12-28 — it would advertise private apps.
- Temporary Cloudflare rule sending `Clear-Site-Data` for the app above — declined 2026-12-28 — the owner uses Safari.

## History

- 2026-12-28: built, deployed and protected (phase 1), then split into Dashboards and MCP only. Which apps are MCP-only was
  decided by reading what each one serves: apps with only OAuth, health and `/mcp` routes count as MCP-only.
- 2026-12-28: MCP marks and AI app names added (`8d72d8d`) after the owner added Analytics Read to the token. Access apps
  alone were not enough to detect MCP, because one public app has MCP without an Access app on `/mcp`. Before deploying, the
  `/mcp` check was run against every live app and the analytics query against the real zone.
- 2026-12-28: UI redesign (`e5210f1`). Owner chose the modern launchpad visual direction with full interactivity (card
  grid, search/filter chips, one-click Copy `/mcp`, badges, iPad polish). Files changed: `src/page.js`, `src/handle.js`,
  `public/app.js`, `public/icon.svg`, `public/manifest.webmanifest`, `tests/index.test.js`, `AGENTS.md`. Visual
  verification in built-in Chromium webview caught and fixed three issues before push: dark-mode `.btn-primary` contrast
  (`#fff` on `#2563eb` instead of `#60a5fa`), compact `.card-meta` row with `/mcp` copy button on 4-badge cards, and
  shorter search placeholder to avoid clipping at `768px`.
- 2026-12-28: custom entry names (`d9aa716`) via Cloudflare KV (`NAMES` binding to `index-names`) and inline
  rename/reset UI on every card; removed obsolete `"Add /mcp to connect an AI app."` subtitle. Created KV namespace,
  bound `NAMES` to Pages production via Cloudflare API, and redeployed successfully. Files changed: `src/names.js`,
  `functions/api/names.js`, `src/discover.js`, `src/handle.js`, `src/page.js`, `public/app.js`, `tests/index.test.js`,
  `SPEC.md`, `AGENTS.md`.
- 2026-12-28: aligned MCP-only cards with Dashboards cards (`1b5ca67`, `src/page.js`, `tests/index.test.js`, `SPEC.md`,
  `AGENTS.md`): removed the printed `<host>/mcp` endpoint box in favor of the subdomain + same `.card-meta` row
  (`MCP` + AI app badges and `/mcp` copy button) and shared `.grid` column sizing.
- 2026-12-28: added async dashboard and MCP health checks (`18a0e4e`, `src/health.js`, `functions/api/health.js`,
  `src/page.js`, `public/app.js`, `tests/index.test.js`, `SPEC.md`, `AGENTS.md`): `POST /api/health` probes dashboards
  via `GET /` (with `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET` Service Token support and honest Access-redirect
  detection) and MCP endpoints via unauthenticated `POST /mcp` (`401 Bearer` = up, `5xx`/timeout = down), displaying
  status dots on cards and MCP badges plus a dynamic `Down (N)` filter chip. Configured `index-health-check` Service
  Token and reusable `Index health check` Service Auth policy across all 13 whole-host private dashboard Access apps,
  redeployed, and verified live with the owner.
- 2026-12-30: the owner saw the "did not say which AI apps" note and hollow rings on two new private apps. Added one retry
  to the analytics query (`0cd3527`; `src/llms.js`, `tests/index.test.js`) and attached `Index health check` to both apps
  through the Cloudflare API, reading each app before and after to confirm that only its policies changed. The policy rule
  had only been written in this file, so agents on other projects missed it; it is now in the global agent rules.
- 2026-12-30: watchdog auto-deploy and live cron verification completed (`7379fc3` + issue #3): Workers Builds connected
  to `master` (proven on `7379fc3`), `WATCHDOG_KV` bound in Cloudflare without committing its namespace ID, all required
  secrets configured (`CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `SITE_HOST`, `ALERT_TO_EMAIL`, `MCP_ONLY`), first
  live `*/5` cron tick confirmed (`2026-12-30T18:21:02Z`: 17 hosts, 16 up, 0 down, 1 unmonitorable), and synthetic
  end-to-end `scheduled()` tests added in `tests/watchdog.test.js` covering disk-backed KV persistence across ticks,
  3-failure alert, recovery email, and DNS-removal pruning.
- 2026-12-30: bug-fix pass (`src/concurrency.js`, `src/discover.js`, `src/health.js`, `src/llms.js`, `src/names.js`,
  `src/page.js`, `public/app.js`, `workers/watchdog/watchdog.js`, `tests/index.test.js`, `AGENTS.md`). Fixed Cloudflare
  Workers 6-connection starvation in `discover()` and `handleHealthCheck()` (sharing `mapWithConcurrency` with the
  watchdog), cancelled unread/error response bodies in `discover()` and `llmsByHost()`, made `isValidHost` fail closed
  when `SITE_HOST` is missing and enforce valid DNS labels + case-insensitive `SITE_HOST` matching, stopped non-MCP cards
  from leaking AI client tokens into `data-llms`/`data-search`, normalized mixed-case KV keys on custom name updates,
  expanded HTML title entity decoding, and fixed `public/app.js` UI bugs (copy button double-click sticking to `"Copied"`,
  clipboard `execCommand` fallback + iPad readonly selection, settling missing/failed MCP health dots and badge tooltips,
  rename focus/detached-form races, and applying browser-restored search queries on load/`pageshow`). Verified via `npm test`
  (43 pass), `node --check public/app.js`, and `npm run build`; frontend UI fixes not yet browser-verified live.
