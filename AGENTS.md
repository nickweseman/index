# AGENTS.md

A private index page that links to every web app on the owner's subdomains and finds new ones by itself. Cloudflare
Pages with one Pages Function; no framework and no dependencies.

## Status (as of 2026-12-28)

- Phase 1 is done and live (`5fe5a7f`, `f86f67c`). The Dashboards / MCP only split followed (`7f24831`).
- Tests: 9 pass (`npm test`).
- Verified 2026-12-28: signed-out requests to the custom domain and the `pages.dev` host return 302 to Access, also after
  the split was deployed. The owner signed in and saw all 14 apps, on the version before the split.
- Not verified: the owner has not confirmed how the split looks live (it was previewed with invented entries in the
  agent's Chromium browser). Also untested: iPad Safari, and a new subdomain appearing on the live site (unit test only).

## Where work picks up next

Nothing is open. New work starts from the owner's request.

## Layout

- `functions/index.js`: the `/` route.
- `src/handle.js`: response, headers and the error path.
- `src/discover.js`: reads DNS and Access apps, filters hostnames, picks names.
- `src/page.js`: the HTML and CSS.
- `scripts/build.mjs`: writes the git-ignored `src/build.generated.js` (footer commit).
- `public/`: static files. `tests/`: invented data on `example.com`.

## How discovery works

- DNS decides what is listed. Access names and page titles only affect labels, so a failure there cannot drop a site.
- To list a new app: give it a proxied DNS record, which a Pages custom domain or a tunnel route does already.
- To rename an entry: rename its whole-host Access app. For a public app, change its page `<title>`.
- A new app is listed under Dashboards. If it only serves MCP, add its subdomain to `MCP_ONLY` and redeploy.
- An Access app only names a host if it covers the whole host, so `/mcp` and OAuth apps are ignored.

## Rules (do not regress)

- The page names private apps. Access must cover the custom domain, the `pages.dev` host and `*.pages.dev`.
- Never commit app names, hostnames, account or zone IDs, or the token. They live in Pages environment variables.
- Send the API token only to `api.cloudflare.com`, never to a listed site.
- A DNS read failure is a 502 with a message, not an empty list.

## Environment

- Pages project: build `npm run build`, output `public`, production branch `master`, preview deployments off.
- Production variables: `SITE_HOST`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `MCP_ONLY` (comma-separated subdomains) and the secret `CF_API_TOKEN` (account-owned token
  "Index page (read-only)": DNS Read on the zone, Access: Apps and Policies Read on the account, no expiry).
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
