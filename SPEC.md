# SPEC.md

## What and why

A private index page on the custom domain that links to every web app on the owner's subdomains. A new subdomain
appears by itself: nobody edits a list.

## Requirements

- List every proxied A, AAAA or CNAME hostname under the zone, except the apex, `www` and the index itself.
- Read the list live on each page load, with no dependency on the owner's PC.
- Label each entry with its custom name (if set in KV), else its Cloudflare Access app name, else its page title, else its subdomain. Allow renaming or resetting any entry inline from the page.
- Separate apps with a page to open ("Dashboards") from those that only serve MCP ("MCP only"). MCP-only entries use
  the same card layout and `/mcp` copy button as Dashboards without a link.
- List phone and TV apps (IPA, APK) in their own section, with a link and no health status. They have no hostname, so they
  come from a setting.
- Mark each dashboard that also has MCP. For every app with MCP, name the AI apps (Claude, Gemini, Meta Muse) that used it
  in the last 7 days.
- Show live health status on every card (asynchronously after page load so slow/down apps never block rendering):
  dashboards via `GET /` (optional Cloudflare Access Service Token support; otherwise Access-gated dashboards show a
  neutral protected state rather than a false "Up"), and MCP endpoints via unauthenticated `POST /mcp` (`401 Bearer` =
  Up, `5xx`/timeout = Down).
- If Cloudflare cannot be read, say so. Never show an empty or partial list as if it were complete.
- Only the owner can open it (Cloudflare Access, One-time PIN).
- Search: an MCP tool, `search_all`, queries every discovered MCP server live and returns compact results grouped by source,
  each with date, snippet, record ID and link. Filters for source, type and dates. Sources that fail are named, never left
  out. Read-only, and no email or financial content is stored. Access is by bearer token or OAuth 2.1. The page for people is
  a debug view only.

## Phases

1. Build, deploy and protect the page. Exit: signed-out requests get a 302 to Access on every hostname, and the owner
   sees all of their subdomains after signing in.

## Approved decisions

- 2027-01-01: installed apps are named by hand in the `INSTALL_APPS` variable, unlike everything else on the page. Reason: the
  owner asked for them, and nothing in Cloudflare knows about them.
- 2027-01-01: source tokens can be pasted on `/search` (Connect) instead of being set as Cloudflare secrets. They are saved
  encrypted in D1, with the key in a Cloudflare secret. Reason: the owner wants to connect a new MCP without a terminal.
- 2027-01-01: search is built for agents first (`search_all`), with a thin `/search` page. Saved searches, recent searches,
  question routing by a language model and the summary card from the first brief are left out: the calling agent does that.
- 2026-12-28: private behind Access, because the list names private apps.
- 2026-12-28: discovery uses a read-only Cloudflare API token (DNS and analytics on this zone, Access apps on the account), stored
  as an encrypted Pages secret.
- 2026-12-28: MCP-only apps are named in a Pages variable, because nothing in Cloudflare says whether an app has a page.
- 2026-12-28: AI apps are shown by recent use in Cloudflare's request analytics, not by a list of configured connections.
  The apps store their own sign-ins separately, and a hand-kept list would go stale.
- 2026-12-28: custom entry names are stored in a Cloudflare KV namespace (`NAMES`) so renames sync across PC and iPad and
  can be edited directly on the page behind the existing Access policy.
- 2026-12-28: live dashboard and MCP health checks run asynchronously via `POST /api/health` without requiring any MCP
  bearer tokens (`POST /mcp` expecting `401 Bearer`). Optional `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`
  Pages secrets enable real origin checks behind Cloudflare Access; without them, Access-redirected dashboards display
  an honest neutral "behind Access" state instead of a false positive.
