# Index

A private Cloudflare Pages index that automatically discovers and lists every web app on the zone's subdomains, paired with a standalone Cloudflare Worker (`workers/watchdog`) that alerts by email on sustained outages and recovery.

## Local Development & Verification

```bash
npm test
npm run build
```

All tests run locally with `node --test` and require no network access.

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
