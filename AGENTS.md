# AGENTS.md

A private index page that links to every web app on the owner's subdomains and finds new ones by itself. Cloudflare
Pages with one Pages Function; no framework and no dependencies.

## Status (as of 2026-12-28)

- Phase 1 is built. Tests: 7 pass (`npm test`).
- Not verified in the repo's record yet: the signed-in page on the live site. That is the owner's check.

## Where work picks up next

Get the owner's result for the signed-in page, record it here and close phase 1. Nothing else is planned.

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
- An Access app only names a host if it covers the whole host, so `/mcp` and OAuth apps are ignored.

## Rules (do not regress)

- The page names private apps. Access must cover the custom domain, the `pages.dev` host and `*.pages.dev`.
- Never commit app names, hostnames, account or zone IDs, or the token. They live in Pages environment variables.
- Send the API token only to `api.cloudflare.com`, never to a listed site.
- A DNS read failure is a 502 with a message, not an empty list.

## Environment

- Pages project: build `npm run build`, output `public`, production branch `master`, preview deployments off.
- Production variables: `SITE_HOST`, `CF_ACCOUNT_ID`, `CF_ZONE_ID` and the secret `CF_API_TOKEN` (account-owned token
  "Index page (read-only)": DNS Read on the zone, Access: Apps and Policies Read on the account, no expiry).
- To rotate the token: roll it under Manage Account → Account API Tokens, update the Pages secret, then redeploy.
- The page reads the DNS API on every load; there is no cache.

## Decided: do not raise again

- Public index — rejected 2026-12-28 — it would advertise private apps.

## History
