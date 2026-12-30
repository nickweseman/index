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

### Deploying `workers/watchdog`

1. **Authenticate Wrangler** (if not already logged in):

   ```bash
   npx wrangler login
   ```

2. **Choose or create a KV namespace** (either reuse the existing `index-names` KV namespace ID — safe because watchdog uses key `watchdog:state` — or create a dedicated namespace):

   ```bash
   npx wrangler kv namespace list
   # Or create a dedicated namespace:
   # npx wrangler kv namespace create index-watchdog-state
   ```

   Replace `REPLACE_WITH_KV_NAMESPACE_ID` in `workers/watchdog/wrangler.jsonc` with your KV namespace ID locally before deploying (do not commit account-specific IDs to a public repo).

3. **Dry-run bundle check** (verifies config and relative imports from `src/`):

   ```bash
   npx wrangler deploy --dry-run --config workers/watchdog/wrangler.jsonc
   ```

4. **Deploy the Worker:**

   ```bash
   npx wrangler deploy --config workers/watchdog/wrangler.jsonc
   ```

5. **Set required Worker secrets** (each command prompts securely for the value; never pass secrets on the command line or commit them):

   ```bash
   npx wrangler secret put CF_API_TOKEN --config workers/watchdog/wrangler.jsonc
   npx wrangler secret put CF_ACCOUNT_ID --config workers/watchdog/wrangler.jsonc
   npx wrangler secret put CF_ZONE_ID --config workers/watchdog/wrangler.jsonc
   npx wrangler secret put SITE_HOST --config workers/watchdog/wrangler.jsonc
   npx wrangler secret put ALERT_TO_EMAIL --config workers/watchdog/wrangler.jsonc
   ```

   Optional secrets (set if applicable):

   ```bash
   # Comma-separated MCP-only subdomains (same value as Pages MCP_ONLY):
   npx wrangler secret put MCP_ONLY --config workers/watchdog/wrangler.jsonc

   # Optional: enable real origin checks on Access-protected dashboards:
   npx wrangler secret put CF_ACCESS_CLIENT_ID --config workers/watchdog/wrangler.jsonc
   npx wrangler secret put CF_ACCESS_CLIENT_SECRET --config workers/watchdog/wrangler.jsonc
   ```

6. **Verify live cron execution logs:**

   ```bash
   npx wrangler tail --config workers/watchdog/wrangler.jsonc
   ```

   Wait for the next 5-minute tick and confirm the structured JSON log (`"event":"watchdog_run"`) lists the expected `totalHosts`, `upCount`, `downCount`, and `unmonitorable` array.

### Deliberate End-to-End Test Alert (and Cleanup)

To verify real email delivery end-to-end without disrupting any live app:

1. In Cloudflare DNS for your zone, create a temporary **proxied** `A` record:
   - Name: `watchdog-test`
   - IPv4 address: `192.0.2.1` (RFC 5737 TEST-NET-1 — guaranteed origin timeout/522)
   - Proxy status: **Proxied**
2. Wait ~15 minutes (3 cron ticks at `*/5 * * * *`) and confirm you receive one email from `watchdog@alerts.nickweseman.com` with subject `[Watchdog] 1 app down: watchdog-test.<your-zone>`.
3. Delete the temporary `watchdog-test` DNS record in Cloudflare DNS.
4. On the next 5-minute tick, the watchdog automatically prunes the removed hostname from `watchdog:state` (or delete the state key manually if desired: `npx wrangler kv key delete watchdog:state --namespace-id <kv-namespace-id> --remote`).
