# AGENTS.md

A private index page that links to every web app on the owner's subdomains and finds new ones by itself. Cloudflare
Pages with Pages Functions; no framework and no dependencies.

## Status (as of 2026-12-28)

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
- MCP-only cards now match Dashboards cards: show the subdomain instead of the full `<host>/mcp` address, use the same
  `.grid` sizing, `MCP` + AI app badges, and `/mcp` copy button (with no link).
- CSP in `src/handle.js` permits `script-src 'self'`, `manifest-src 'self'`, and `connect-src 'self'` (no inline
  scripts); `public/app.js` is cache-busted with `?v=<build>` so deploys never serve stale JS.
- Tests: 17 pass (`npm test`); `npm run build` succeeds.
- Verified 2026-12-28 (local preview with fake `example.com` data and in-memory KV in built-in Chromium webview):
  inline rename, Enter-to-save, search filtering by renamed title, Reset back to detected name, MCP-only rename, reload
  persistence, and desktop (`1280×900`) / iPad portrait (`768×1024`) layout with open rename forms passed with zero
  console or CSP errors.
- Verified 2026-12-28 (Cloudflare API): KV namespace `index-names` created, bound as `NAMES` on production (all 5
  existing environment variables preserved), and redeploy of `d9aa716` succeeded.
- Verified 2026-12-28 (live, prior version): signed-out requests return 302 to Access; owner confirmed MCP marks and AI
  app names live.
- Not verified: live inline rename/reset in Edge on Windows and iPad Safari (including cross-device sync and light/dark
  mode), and a new subdomain appearing on the live site (unit test only).

## Where work picks up next

Verify the deployed UI and inline renaming live in Edge on Windows and iPad Safari (light and dark mode), checking
rename, reset, cross-device sync, search, filter chips, and Copy `/mcp` buttons. Address any tweaks the owner requests.

## Layout

- `functions/index.js`: the `/` route.
- `functions/api/names.js`: `PUT`/`DELETE /api/names` for saving and resetting custom entry names in KV.
- `src/handle.js`: response, headers and the error path.
- `src/discover.js`: reads DNS, Access apps, and KV custom names, filters hostnames, picks names, detects MCP.
- `src/names.js`: KV read/write and validation for custom entry names.
- `src/llms.js`: which AI apps used each MCP, from Cloudflare's request analytics.
- `src/page.js`: the HTML and CSS (modern launchpad card grid, inline rename form, badges, toolbar, alerts, error view).
- `scripts/build.mjs`: writes the git-ignored `src/build.generated.js` (footer commit).
- `public/`: static files (`app.js` for search/filtering/copy/rename, `icon.svg`, `manifest.webmanifest`).
- `tests/`: invented data on `example.com`.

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
- If the analytics query fails (5 second limit), the page still lists every app, with a note in place of the AI app names.

## Rules (do not regress)

- The page names private apps. Access must cover the custom domain, the `pages.dev` host and `*.pages.dev`.
- Never commit app names, hostnames, account or zone IDs, or the token. They live in Pages environment variables.
- Send the API token only to `api.cloudflare.com`, never to a listed site.
- A DNS read failure is a 502 with a message, not an empty list.

## Environment

- Pages project: build `npm run build`, output `public`, production branch `master`, preview deployments off.
- Production variables: `SITE_HOST`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `MCP_ONLY` (comma-separated subdomains), the secret
  `CF_API_TOKEN`, and KV namespace binding `NAMES` (for custom entry names).
- The token is account-owned and named "Index page (read-only)", with no expiry. Permissions: DNS Read and Analytics Read on
  the zone, and Access: Apps and Policies Read on the account.
- To change its permissions: Manage Account → Account API Tokens (not the profile's API tokens page), then edit the existing
  policy for the zone. In a new policy, zone permissions such as Zone Analytics only appear after switching "Entire Account"
  to "Specified Domains". Save the token at the end. Its value does not change, so no secret update or redeploy is needed.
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
- 2026-12-28: aligned MCP-only cards with Dashboards cards (`src/page.js`, `tests/index.test.js`, `SPEC.md`,
  `AGENTS.md`): removed the printed `<host>/mcp` endpoint box in favor of the subdomain + same `.card-meta` row
  (`MCP` + AI app badges and `/mcp` copy button) and shared `.grid` column sizing.
