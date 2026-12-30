import {
  hostsFromDns,
  listAll,
  mcpHostsFromAccess,
  namesFromAccess,
  parseMcpOnly,
  tidyName,
} from '../../src/discover.js';
import { checkDashboard, checkMcp, hasServiceToken } from '../../src/health.js';

export const WATCHDOG_STATE_KEY = 'watchdog:state';
export const WATCHDOG_TIMEOUT_MS = 10_000;
export const MAX_CONCURRENT_PROBES = 6;
export const FAILURE_THRESHOLD = 3;
export const REALERT_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const ALLOWED_FROM_DOMAIN = '@alerts.nickweseman.com';
export const DEFAULT_FROM_EMAIL = 'watchdog@alerts.nickweseman.com';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_FROM_RE = /^[^\s@]+@alerts\.nickweseman\.com$/i;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatDuration(ms) {
  const safeMs = Math.max(0, Number.isFinite(ms) ? Math.floor(ms) : 0);
  if (safeMs < 60_000) {
    const secs = Math.floor(safeMs / 1000);
    return `${secs}s`;
  }
  const totalMinutes = Math.floor(safeMs / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  return parts.join(' ');
}

export function resolveEmailConfig(env) {
  const to = typeof env?.ALERT_TO_EMAIL === 'string' ? env.ALERT_TO_EMAIL.trim() : '';
  if (!EMAIL_RE.test(to)) {
    throw new Error('ALERT_TO_EMAIL secret is missing or invalid.');
  }

  const from =
    typeof env?.ALERT_FROM_EMAIL === 'string' && env.ALERT_FROM_EMAIL.trim()
      ? env.ALERT_FROM_EMAIL.trim()
      : DEFAULT_FROM_EMAIL;
  if (!ALLOWED_FROM_RE.test(from)) {
    throw new Error(`ALERT_FROM_EMAIL must be an ${ALLOWED_FROM_DOMAIN} address.`);
  }

  return { from, to };
}

export async function discoverTargets(env, fetchFn) {
  const token = typeof env?.CF_API_TOKEN === 'string' ? env.CF_API_TOKEN.trim() : '';
  const accountId = typeof env?.CF_ACCOUNT_ID === 'string' ? env.CF_ACCOUNT_ID.trim() : '';
  const zoneId = typeof env?.CF_ZONE_ID === 'string' ? env.CF_ZONE_ID.trim() : '';
  const siteHost = typeof env?.SITE_HOST === 'string' ? env.SITE_HOST.trim().toLowerCase() : '';
  if (!token || !accountId || !zoneId || !siteHost || !siteHost.includes('.')) {
    throw new Error('Missing required Cloudflare discovery configuration (CF_API_TOKEN, CF_ACCOUNT_ID, CF_ZONE_ID, SITE_HOST).');
  }

  const [records, apps] = await Promise.all([
    listAll(`/zones/${zoneId}/dns_records`, token, fetchFn),
    listAll(`/accounts/${accountId}/access/apps`, token, fetchFn),
  ]);

  const accessNames = namesFromAccess(apps);
  const accessMcp = mcpHostsFromAccess(apps);
  const mcpOnly = parseMcpOnly(env.MCP_ONLY);
  const zone = siteHost.slice(siteHost.indexOf('.') + 1);

  return hostsFromDns(records, siteHost)
    .sort((a, b) => a.localeCompare(b))
    .map((host) => {
      const sub = host.slice(0, -zone.length - 1);
      return {
        host,
        sub,
        name: tidyName(accessNames.get(host) || sub),
        mcpOnly: mcpOnly.has(sub),
        hasMcpAccess: accessMcp.has(host),
      };
    });
}

export async function probeTarget(target, env, fetchFn) {
  if (target.mcpOnly || target.hasMcpAccess) {
    const mcpResult = await checkMcp(target.host, fetchFn, WATCHDOG_TIMEOUT_MS);
    if (mcpResult.status === 'access' && !target.mcpOnly) {
      const dashResult = await checkDashboard(target.host, env, fetchFn, WATCHDOG_TIMEOUT_MS);
      return { host: target.host, name: target.name, probe: 'dashboard', ...dashResult };
    }
    return { host: target.host, name: target.name, probe: 'mcp', ...mcpResult };
  }
  const dashResult = await checkDashboard(target.host, env, fetchFn, WATCHDOG_TIMEOUT_MS);
  return { host: target.host, name: target.name, probe: 'dashboard', ...dashResult };
}

function normalizeState(raw) {
  const targets = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.targets && typeof raw.targets === 'object') {
    for (const [host, entry] of Object.entries(raw.targets)) {
      if (!entry || typeof entry !== 'object') continue;
      targets[host.toLowerCase()] = {
        consecutiveFailures: Number.isInteger(entry.consecutiveFailures) && entry.consecutiveFailures > 0
          ? entry.consecutiveFailures
          : 0,
        firstFailedAt: Number.isFinite(entry.firstFailedAt) ? entry.firstFailedAt : null,
        alertedAt: Number.isFinite(entry.alertedAt) ? entry.alertedAt : null,
        lastAlertedAt: Number.isFinite(entry.lastAlertedAt) ? entry.lastAlertedAt : null,
        lastDetail: typeof entry.lastDetail === 'string' ? entry.lastDetail : 'Down',
        probe: entry.probe === 'mcp' ? 'mcp' : 'dashboard',
      };
    }
  }
  return { version: 1, targets };
}

async function readState(kv) {
  const raw = await kv.get(WATCHDOG_STATE_KEY, 'json');
  return normalizeState(raw);
}

function appCountLabel(count) {
  return `${count} ${count === 1 ? 'app' : 'apps'}`;
}

export function buildOutageEmail(items, { isReminder, newlyAlertedHosts, now }) {
  const sorted = [...items].sort((a, b) => a.host.localeCompare(b.host));
  const count = sorted.length;
  const first = sorted[0].host;
  const suffix = count > 1 ? ` (+${count - 1} more)` : '';
  const verb = isReminder ? 'still down' : 'down';
  const subject = `[Watchdog] ${appCountLabel(count)} ${verb}: ${first}${suffix}`;
  const checkedAt = new Date(now).toISOString();
  const showMixedTag = !isReminder && newlyAlertedHosts.size < count;

  const textLines = [
    isReminder
      ? `${appCountLabel(count)} still failing health checks (24h reminder).`
      : `${appCountLabel(count)} failed ${FAILURE_THRESHOLD}+ consecutive health checks.`,
    `Checked at: ${checkedAt}`,
    '',
    ...sorted.map((item) => {
      const duration = formatDuration(now - (item.firstFailedAt ?? now));
      const tag = showMixedTag ? (newlyAlertedHosts.has(item.host) ? ' [new]' : ' [still down]') : '';
      return `- ${item.host} (${item.probe}): ${item.lastDetail} — ${item.consecutiveFailures} consecutive failures, down ${duration}${tag}`;
    }),
  ];

  const htmlItems = sorted
    .map((item) => {
      const duration = formatDuration(now - (item.firstFailedAt ?? now));
      const tag = showMixedTag ? (newlyAlertedHosts.has(item.host) ? ' <strong>[new]</strong>' : ' [still down]') : '';
      return `<li><strong>${escapeHtml(item.host)}</strong> (${escapeHtml(item.probe)}): ${escapeHtml(item.lastDetail)} &mdash; ${item.consecutiveFailures} consecutive failures, down ${escapeHtml(duration)}${tag}</li>`;
    })
    .join('');

  const html = [
    `<p>${escapeHtml(
      isReminder
        ? `${appCountLabel(count)} still failing health checks (24h reminder).`
        : `${appCountLabel(count)} failed ${FAILURE_THRESHOLD}+ consecutive health checks.`,
    )}</p>`,
    `<p>Checked at: <code>${escapeHtml(checkedAt)}</code></p>`,
    `<ul>${htmlItems}</ul>`,
  ].join('\n');

  return { subject, text: textLines.join('\n'), html };
}

export function buildRecoveryEmail(items, { stillDown, now }) {
  const sorted = [...items].sort((a, b) => a.host.localeCompare(b.host));
  const count = sorted.length;
  const first = sorted[0].host;
  const suffix = count > 1 ? ` (+${count - 1} more)` : '';
  const subject = `[Watchdog] ${appCountLabel(count)} recovered: ${first}${suffix}`;
  const checkedAt = new Date(now).toISOString();

  const textLines = [
    `${appCountLabel(count)} back up.`,
    `Checked at: ${checkedAt}`,
    '',
    ...sorted.map((item) => `- ${item.host} (${item.probe}): up (${item.detail}) — downtime ${formatDuration(item.downtimeMs)}`),
  ];

  if (stillDown.length > 0) {
    const remaining = [...stillDown].sort((a, b) => a.host.localeCompare(b.host));
    textLines.push('', `Still down (${remaining.length}): ${remaining.map((item) => item.host).join(', ')}`);
  }

  const htmlItems = sorted
    .map(
      (item) =>
        `<li><strong>${escapeHtml(item.host)}</strong> (${escapeHtml(item.probe)}): up (${escapeHtml(item.detail)}) &mdash; downtime ${escapeHtml(formatDuration(item.downtimeMs))}</li>`,
    )
    .join('');

  const remainingHtml =
    stillDown.length > 0
      ? `<p>Still down (${stillDown.length}): ${escapeHtml(
          [...stillDown]
            .sort((a, b) => a.host.localeCompare(b.host))
            .map((item) => item.host)
            .join(', '),
        )}</p>`
      : '';

  const html = [
    `<p>${escapeHtml(`${appCountLabel(count)} back up.`)}</p>`,
    `<p>Checked at: <code>${escapeHtml(checkedAt)}</code></p>`,
    `<ul>${htmlItems}</ul>`,
    remainingHtml,
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, text: textLines.join('\n'), html };
}

async function sendAlertEmail(env, message) {
  if (!env?.EMAIL || typeof env.EMAIL.send !== 'function') {
    throw new Error('EMAIL send_email binding is not configured.');
  }
  const { from, to } = resolveEmailConfig(env);
  await env.EMAIL.send({
    from: { email: from, name: 'Index Watchdog' },
    to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export async function runWatchdog(env, fetchFn, now = Date.now(), logger = console) {
  if (!env?.WATCHDOG_KV) {
    throw new Error('WATCHDOG_KV binding is not configured.');
  }

  const discovered = await discoverTargets(env, fetchFn);
  const probeResults = await mapWithConcurrency(discovered, MAX_CONCURRENT_PROBES, (target) =>
    probeTarget(target, env, fetchFn),
  );
  probeResults.sort((a, b) => a.host.localeCompare(b.host));

  const prevState = await readState(env.WATCHDOG_KV);
  const nextTargets = {};

  const unmonitorable = [];
  const downNow = [];
  const newlyAlerted = [];
  const dueForReminder = [];
  const allAlertedDown = [];
  const recovered = [];
  let upCount = 0;

  for (const result of probeResults) {
    const prev = prevState.targets[result.host] ?? null;

    if (result.status === 'access') {
      unmonitorable.push(result);
      continue;
    }

    if (result.status === 'up') {
      upCount += 1;
      if (prev && prev.alertedAt != null) {
        const startedAt = prev.firstFailedAt ?? prev.alertedAt;
        recovered.push({
          host: result.host,
          name: result.name,
          probe: result.probe,
          detail: result.detail,
          downtimeMs: Math.max(0, now - startedAt),
          prev,
        });
        // Hold prior state until recovery email succeeds.
        nextTargets[result.host] = { ...prev };
      }
      continue;
    }

    // status === 'down'
    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
    const firstFailedAt = prev?.firstFailedAt ?? now;
    const entry = {
      consecutiveFailures,
      firstFailedAt,
      alertedAt: prev?.alertedAt ?? null,
      lastAlertedAt: prev?.lastAlertedAt ?? null,
      lastDetail: result.detail || 'Down',
      probe: result.probe,
    };
    nextTargets[result.host] = entry;
    const item = { ...result, ...entry };
    downNow.push(item);

    if (consecutiveFailures >= FAILURE_THRESHOLD) {
      if (entry.alertedAt == null) {
        newlyAlerted.push(item);
      } else {
        const lastSent = entry.lastAlertedAt ?? entry.alertedAt;
        if (now - lastSent >= REALERT_INTERVAL_MS) {
          dueForReminder.push(item);
        }
      }
      allAlertedDown.push(item);
    }
  }

  let outageEmailSent = false;
  let outageEmailType = null;
  let recoveryEmailSent = false;
  const emailErrors = [];

  if (newlyAlerted.length > 0 || dueForReminder.length > 0) {
    const isReminder = newlyAlerted.length === 0;
    const newlyAlertedHosts = new Set(newlyAlerted.map((item) => item.host));
    const message = buildOutageEmail(allAlertedDown, { isReminder, newlyAlertedHosts, now });
    try {
      await sendAlertEmail(env, message);
      outageEmailSent = true;
      outageEmailType = isReminder ? 'reminder' : 'outage';
      for (const item of allAlertedDown) {
        const targetState = nextTargets[item.host];
        if (targetState.alertedAt == null) targetState.alertedAt = now;
        targetState.lastAlertedAt = now;
      }
    } catch (err) {
      emailErrors.push(`outage: ${err.message}`);
      logger.error('Watchdog outage email failed:', err.message);
    }
  }

  if (recovered.length > 0) {
    const message = buildRecoveryEmail(recovered, { stillDown: allAlertedDown, now });
    try {
      await sendAlertEmail(env, message);
      recoveryEmailSent = true;
      for (const item of recovered) {
        delete nextTargets[item.host];
      }
    } catch (err) {
      emailErrors.push(`recovery: ${err.message}`);
      logger.error('Watchdog recovery email failed:', err.message);
    }
  }

  const nextState = { version: 1, targets: nextTargets };
  const stateChanged = JSON.stringify(nextState) !== JSON.stringify(prevState);
  if (stateChanged) {
    await env.WATCHDOG_KV.put(WATCHDOG_STATE_KEY, JSON.stringify(nextState));
  }

  const summary = {
    event: 'watchdog_run',
    checkedAt: new Date(now).toISOString(),
    totalHosts: probeResults.length,
    upCount,
    downCount: downNow.length,
    unmonitorableCount: unmonitorable.length,
    hasServiceToken: hasServiceToken(env),
    unmonitorable: unmonitorable.map((r) => r.host),
    down: downNow.map((r) => ({
      host: r.host,
      probe: r.probe,
      detail: r.lastDetail,
      failures: r.consecutiveFailures,
    })),
    actions: {
      outageEmailSent,
      outageEmailType,
      alertedHosts: outageEmailSent ? allAlertedDown.map((r) => r.host) : [],
      recoveryEmailSent,
      recoveredHosts: recoveryEmailSent ? recovered.map((r) => r.host) : [],
      stateWritten: stateChanged,
      emailErrors,
    },
  };

  logger.log(JSON.stringify(summary));
  return summary;
}
