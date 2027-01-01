# Index

A private Cloudflare Pages index that automatically discovers and lists every web app on the zone's subdomains, paired with a standalone Cloudflare Worker (`workers/watchdog`) that alerts by email on sustained outages and recovery.

## Local Development & Verification

```bash
npm test
npm run build
```

All tests run locally with `node --test` and require no network access.

---

## Search (`/mcp`)

`search_all` is an MCP tool for AI agents: one call searches every MCP server the index discovers, live, and returns
compact grouped results. `list_sources` is the registry. `/search` is a thin debug page for the same two things.

`search_all(query, sources?, types?, after?, before?, per_source?)`. The filters also work inside the query
(`source:`, `type:`, `after:`, `before:`). `after` includes its date, `before` does not. Example, on invented data:

```
"equinox service cost warranty": 14 results in 3 of 8 sources, 1.2s
NOT SEARCHED, results are incomplete: bank: unreachable (HTTP 530)

## garage (Garage app; link https://garage.example.com/)
2026-11-19 | service | Front brake pads | $412.50 | 2016 Chevrolet Equinox · Corner Garage · 24 month warranty on parts | id=equinox:1
+ 10 more in garage
```

Each line is date, type, title, amount, snippet and record ID. A link pattern shared by a group is printed once, in its
header. Serial numbers, last-4 and order numbers are matched exactly and listed first.

### From discovery to adapter

1. `src/discover.js` finds the MCP hosts (DNS and Access). The list is saved for 10 minutes. There is no list in the code.
2. The search asks each server for its tools (saved for 6 hours) and picks an adapter **by tool names**, never by hostname.
3. An adapter in `src/search/adapters.js` is a small config: tool, arguments, where the rows are, which field is which.
   A server without one still works if it has a read-only tool that takes a text query (`genericAdapter`).
4. Calls run in parallel, 3 seconds per source (6 for the slow ones, `slow: true`), at most 6 requests at once and 46 per search
   (the Workers Free limit is 50). The widest search of 16 sources uses all 46, so it stays inside only because of these savings:
   above 10 sources, a source that takes one word at a time gets two words, not three; budgets and goals are read only when the
   query says so or asks for the type; and search tools that take any word get one call. A new source or call needs a saving
   elsewhere, or a wider search tool in that MCP. Sources past the limit are named as skipped.
   When a server has its own search over everything (`instead` in its adapter: `search_monarch`, `search_vehicles`,
   `search_workouts`, `search_network`), that one call replaces the calls it covers, and servers without it keep the old ones.
   A source that says part of it was not searched is labeled partial.
5. Every source is in the answer with a status. Failures are named, with the index's health probe used to tell slow from down.

### Adding a source

Publish the app with an `/mcp` path as usual, then connect it as below or add one secret: `MCP_TOKEN_<SUBDOMAIN>` (capitals, other characters as
`_`) with its bearer token. It joins at the next search after the saved list expires, or at once with "Check all now" on
`/search`. Write an adapter only if the automatic one reads its fields badly. Sources with no search tool are listed as gaps.

Servers outside the zone cannot be discovered by DNS. `EXTERNAL_SOURCES` in `adapters.js` lists the only one, Todoist.

**Connect it on the page:** open the index, press **Connect MCP**, press Connect next to the source and paste its bearer token.
The token is tried first and saved only if it works. It is used from the next search, with no deploy.

- Saved tokens are in D1 (`source_tokens`), encrypted with AES-256-GCM. The key is the `TOKEN_KEY` secret, so the database alone
  does not reveal them, and each is bound to its source's address. They are never logged or sent back to the page.
- `/api/connect` needs the Access sign-in, checked again in code. A token goes only to an address the index discovered.
- A pasted token wins over a `MCP_TOKEN_*` secret. Disconnect removes only the pasted one.
- If `TOKEN_KEY` is lost or changed, the sources say "its saved token could not be read": paste the tokens again.

### Secrets and settings (Pages project `index-page`, Production)

| Name | Kind | What |
|---|---|---|
| `TOKEN_KEY` | secret | 32 random bytes in base64. Encrypts the tokens pasted on the page |
| `MCP_TOKEN_<SUBDOMAIN>` | optional secret, one per source | That source's static bearer token, if it is not connected on the page |
| `MCP_TOKEN_TODOIST` | optional secret | Todoist token |
| `MCP_BEARER_TOKEN_HASH` | secret | SHA-256 of this site's own `/mcp` token |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET_HASH`, `OAUTH_CLIENT_REDIRECTS` | optional | A fixed OAuth client for apps that cannot register themselves |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | variables | Used to check the Access sign-in again. Without them `/search` and OAuth approval stay closed |
| `DB` | D1 binding (`index-search`) | OAuth clients, codes and tokens, as hashes, and the encrypted source tokens. Tables are made on first use, so there is no migration step |
| `NAMES` | KV binding | Also holds the saved source list and tool lists |
| `INSTALL_APPS` | optional variable | Phone and TV apps for the "Installed on devices" section, as JSON: `[{"name": "Sample", "kind": "IPA", "url": "https://..."}]`. The link must be https. Applies from the next deploy |
| `CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `SITE_HOST`, `MCP_ONLY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | existing | The index page |

`node scripts/connect-sources.mjs <zone> <subdomain> ... --mint` takes each token from the clipboard, tries it, stores it
and sets the secret without showing it. `--mint` also makes this site's own token. Secrets apply from the next deploy.

### Privacy and safety decisions

- **Nothing found is stored.** No index, no result cache, no search history, and queries are not logged. Only host names and
  tool definitions are saved.
- **Read-only, enforced in code.** Every call passes `isReadTool`, which allows only names that start with search, find, list,
  get, lookup, query or read, and refuses a tool that says it is not read-only.
- **A token goes only to its own source.** Redirects are not followed.
- **No language model here.** The calling agent plans and summarizes better, and no email or bank data goes to another service.
- Results contain text from emails and files. The server tells agents to treat it as data.
- `/mcp` and the OAuth machine endpoints bypass Access and check their own tokens. Everything else is behind Access.

### OAuth

Discovery, dynamic registration (10 per 10 minutes, 50 clients), PKCE S256, one scope (`search:read`), 1-hour access tokens
bound to this `/mcp`, and 30-day refresh tokens that rotate. Reusing an old one ends that approval. To end every OAuth
connection at once, without touching the bearer token, run this in the D1 console for `index-search`:
`DELETE FROM oauth_tokens; DELETE FROM oauth_codes;`

### Limits

- Mail searches the folder its server searches by default, the inbox.
- Links: Monarch's record link is from its known URL pattern and has not been opened by hand. Several apps have no page per
  record, so their link is the app itself. Mail and documents have no page, so the record ID is the way in.
- Workouts cover the last 100 sessions; narrow with `after`/`before` for older ones.

Demo on invented data: `node tests/support/demo-server.mjs --down`, then open `http://localhost:8788/search`.
Screenshots: [home](docs/search/home.jpg), [results with two failed sources](docs/search/results-partial-failure.jpg),
[phone width](docs/search/phone-width.jpg).

---

## Watchdog Worker (`workers/watchdog`)

`workers/watchdog` is a standalone Cloudflare Worker with a `*/5 * * * *` cron trigger that reuses the index page's discovery (`src/discover.js`: `listAll`, `hostsFromDns`, `mcpHostsFromAccess`, `namesFromAccess`, `parseMcpOnly`) and health probing (`src/health.js`: `checkMcp`, `checkDashboard`) modules — there is no duplicated or hardcoded hostname list.

### How It Works

1. **Discovery:** On every 5-minute run, the Worker lists proxied DNS records and Cloudflare Access apps via the Cloudflare API (same rules as the index page: excludes the zone apex, `www`, `SITE_HOST`, unproxied records, and wildcards).
2. **Probing (10s timeout per target, max 6 concurrent probes):**
   - Probes are bounded to 6 concurrent connections (matching Cloudflare Workers' outbound connection limit) so each target gets its full 10s timeout even if 6+ other hosts hang.
   - **MCP hosts** (hosts with an `/mcp` Access app or listed in `MCP_ONLY`) are probed with `checkMcp` (`POST https://<host>/mcp`, unauthenticated: `401 Bearer` = up, `5xx`/timeout/unreachable = down).
   - **Public dashboards** (and Access-protected dashboards when Service Token secrets are configured) are probed with `checkDashboard` (`GET https://<host>/`).
   - `CF_API_TOKEN` is only ever sent to `api.cloudflare.com`, never to probed sites.
3. **Sustained outage threshold & KV persistence:**
   - State is persisted in Cloudflare KV (`WATCHDOG_KV` binding) under key `watchdog:state`, which cannot collide with the index page's `custom-names` key (so the Worker can safely share the existing `index-names` KV namespace or use a dedicated namespace).
   - A single or double failed probe never sends email. An outage alert is sent only after **3 consecutive failures** of the same target (~15 minutes).
   - Simultaneous failures (e.g., PC or Cloudflare Tunnel outage) are grouped into **one email** listing every down target, with a subject naming the count and first target (e.g., `[Watchdog] 4 apps down: alpha.example.com (+3 more)`).
   - While targets stay down, re-alerts are suppressed to **at most once per 24 hours**.
   - When previously-alerted targets return to `up`, **exactly one recovery email** is sent including each target's downtime duration.
4. **Email delivery:**
   - Uses a Cloudflare Email Sending `send_email` binding named `EMAIL`.
   - Sender defaults to `watchdog@alerts.nickweseman.com` (and must belong to `@alerts.nickweseman.com`).
   - Recipient is read exclusively from the `ALERT_TO_EMAIL` Worker secret — never hardcoded or caller-controlled. The Worker's `fetch` handler returns `404` and `workers_dev` is disabled.

### Monitored vs. Unmonitorable Hosts

| Host Category | Probe Used | Monitored? |
|---|---|---|
| MCP hosts (`/mcp` Access app or `MCP_ONLY`) | `checkMcp` (`POST /mcp`) | **Yes** (`401 Bearer` reaches origin) |
| Public dashboards (no Access) | `checkDashboard` (`GET /`) | **Yes** |
| Access-protected dashboards **with** `CF_ACCESS_CLIENT_ID` + `CF_ACCESS_CLIENT_SECRET` secrets and `Index health check` policy | `checkDashboard` (`GET /` + Service Token) | **Yes** |
| **Access-only dashboards** (whole-host Access app, no `/mcp` bypass, and no Service Token headers or missing `Index health check` policy) | `checkDashboard` returns `access` (`302` to Access login) | **No — Unmonitorable** |

**Why Access-only hosts are unmonitorable:** An unauthenticated `GET /` against a Cloudflare Access-protected host returns an edge `302` redirect to the Access login page even when the origin server is completely offline. Because origin liveness is indistinguishable from an Access redirect, those hosts **never generate alerts** and are listed in every cron run's structured JSON log under `"unmonitorable"`. To monitor them, configure the `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` Worker secrets and attach the reusable `Index health check` Service Auth policy to each whole-host Access app.

### Deploying

**A push to `master` is the whole deploy**, for both the index page (Cloudflare Pages) and the watchdog (Cloudflare
Workers Builds, which runs `npx wrangler deploy --config workers/watchdog/wrangler.jsonc`). Nobody runs a deploy command,
so never list one as a step to finish a task.

- The watchdog builds on every push, because it bundles code from `src/`.
- Build settings live in Cloudflare (`index-watchdog` -> Settings -> Builds), not in this repo.
- The KV namespace is bound to the Worker in Cloudflare. The config has no `id`, and each deploy keeps the existing one.
- Secrets are one-time setup in Cloudflare (`index-watchdog` -> Settings -> Variables and Secrets) and survive deploys.
  Required: `CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ZONE_ID`, `SITE_HOST`, `ALERT_TO_EMAIL`. Optional: `MCP_ONLY` (same value
  as the Pages variable), and `CF_ACCESS_CLIENT_ID` + `CF_ACCESS_CLIENT_SECRET` for real checks of Access-only dashboards.
- To check a run, open the Worker's logs and look for `"event":"watchdog_run"`, logged every 5 minutes.
- To check that a change bundles: `npx wrangler deploy --dry-run --config workers/watchdog/wrangler.jsonc`.
- **Rollback:** revert the commit and push to `master` (auto-redeploys both Pages and `index-watchdog`), or roll back to
  a previous deployment/version in the Cloudflare dashboard.

### Deliberate End-to-End Test Alert (and Cleanup)

To verify real email delivery end-to-end without disrupting any live app:

1. In Cloudflare DNS for your zone, create a temporary **proxied** `A` record:
   - Name: `watchdog-test`
   - IPv4 address: `192.0.2.1` (RFC 5737 TEST-NET-1 — guaranteed origin timeout/522)
   - Proxy status: **Proxied**
2. Wait ~15 minutes (3 cron ticks at `*/5 * * * *`) and confirm you receive one email from `watchdog@alerts.nickweseman.com` with subject `[Watchdog] 1 app down: watchdog-test.<your-zone>`.
3. Delete the temporary `watchdog-test` DNS record in Cloudflare DNS.
4. On the next 5-minute tick, the watchdog automatically prunes the removed hostname from `watchdog:state` (or delete the state key manually if desired: `npx wrangler kv key delete watchdog:state --namespace-id <kv-namespace-id> --remote`).
