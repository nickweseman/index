import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CUSTOM_NAMES_KEY } from '../src/names.js';
import workerEntry from '../workers/watchdog/index.js';
import {
  DEFAULT_FROM_EMAIL,
  FAILURE_THRESHOLD,
  MAX_CONCURRENT_PROBES,
  REALERT_INTERVAL_MS,
  WATCHDOG_STATE_KEY,
  WATCHDOG_TIMEOUT_MS,
  formatDuration,
  resolveEmailConfig,
  runWatchdog,
} from '../workers/watchdog/watchdog.js';

const BASE_TIME = Date.parse('2026-12-30T12:00:00.000Z');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

const rec = (name, extra) => ({ type: 'CNAME', name, proxied: true, ...extra });
const apiPage = (result, total_pages = 1) => Response.json({ success: true, result, result_info: { total_pages } });

const okDashboard = () => new Response('ok', { status: 200 });
const okMcp = () =>
  new Response('', {
    status: 401,
    headers: { 'www-authenticate': 'Bearer resource_metadata="https://example.com/.well-known/oauth-protected-resource"' },
  });
const accessRedirect = (host) =>
  new Response('', {
    status: 302,
    headers: { location: `https://team.cloudflareaccess.com/cdn-cgi/access/login/${host}` },
  });
const down502 = () => new Response('bad gateway', { status: 502 });

function createKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  let puts = 0;
  return {
    async get(key, type) {
      const value = store.get(key);
      if (value == null) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(key, value) {
      puts += 1;
      store.set(key, value);
    },
    readRaw(key) {
      return store.get(key);
    },
    get putCount() {
      return puts;
    },
  };
}

function createMailer({ failNext = false } = {}) {
  const sent = [];
  let shouldFail = failNext;
  return {
    sent,
    setFail(v) {
      shouldFail = v;
    },
    binding: {
      async send(message) {
        if (shouldFail) throw new Error('Email service unavailable');
        sent.push(message);
        return { messageId: `msg-${sent.length}` };
      },
    },
  };
}

function createLogger() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    log(msg) {
      logs.push(msg);
    },
    error(...args) {
      errors.push(args.join(' '));
    },
  };
}

function makeEnv({ kv, mailer, extra = {} } = {}) {
  return {
    CF_API_TOKEN: 'secret-api-token',
    CF_ACCOUNT_ID: 'acct-123',
    CF_ZONE_ID: 'zone-456',
    SITE_HOST: 'index.example.com',
    ALERT_TO_EMAIL: 'owner@example.com',
    WATCHDOG_KV: kv ?? createKv(),
    EMAIL: (mailer ?? createMailer()).binding,
    ...extra,
  };
}

function createFetch({ dns = [[]], access = [[]], responses = {}, expectServiceToken = false } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers });
    if (u.host === 'api.cloudflare.com') {
      assert.equal(init.headers?.Authorization, 'Bearer secret-api-token');
      const pages = u.pathname.endsWith('/dns_records') ? dns : access;
      if (pages === 'fail') return new Response('forbidden', { status: 403 });
      const pageIdx = Number(u.searchParams.get('page')) - 1;
      return apiPage(pages[pageIdx], pages.length);
    }

    // Token must never leak to probed hosts
    assert.equal(init.headers?.Authorization, undefined, 'CF_API_TOKEN must never be sent to probed sites');
    if (u.pathname === '/mcp') {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers, undefined, 'MCP probes must not send any headers');
    } else if (expectServiceToken) {
      assert.equal(init.headers?.['CF-Access-Client-Id'], 'svc-id.access');
      assert.equal(init.headers?.['CF-Access-Client-Secret'], 'svc-secret');
    } else {
      assert.equal(init.headers, undefined);
    }

    const key = `${u.host}${u.pathname}`;
    const handler = responses[key] ?? responses[u.host];
    if (!handler) throw new Error(`No fake response for ${key}`);
    return typeof handler === 'function' ? handler(u, init) : handler;
  };
  return { fetchFn, calls };
}

test('wrangler.jsonc and Worker entry satisfy A1/A4/A7 structural requirements', async () => {
  const raw = readFileSync(new URL('../workers/watchdog/wrangler.jsonc', import.meta.url), 'utf8');
  const stripped = raw.replace(/^\s*\/\/.*$/gm, '');
  const config = JSON.parse(stripped);

  assert.equal(config.name, 'index-watchdog');
  assert.equal(config.main, 'index.js');
  assert.equal(config.workers_dev, false);
  assert.deepEqual(config.triggers?.crons, ['*/5 * * * *']);
  assert.equal(config.send_email?.[0]?.name, 'EMAIL');
  assert.equal(config.send_email?.[0]?.destination_address, undefined);
  assert.equal(config.send_email?.[0]?.allowed_destination_addresses, undefined);
  assert.equal(config.kv_namespaces?.[0]?.binding, 'WATCHDOG_KV');
  assert.match(config.vars?.ALERT_FROM_EMAIL ?? '', /@alerts\.nickweseman\.com$/i);
  assert.doesNotMatch(raw, /destination_address|allowed_destination_addresses|ALERT_TO_EMAIL|CF_API_TOKEN/i);

  assert.notEqual(WATCHDOG_STATE_KEY, CUSTOM_NAMES_KEY);
  assert.match(WATCHDOG_STATE_KEY, /^watchdog:/);
  assert.equal(WATCHDOG_TIMEOUT_MS, 10_000);
  assert.equal(MAX_CONCURRENT_PROBES, 6);
  assert.equal(FAILURE_THRESHOLD, 3);
  assert.equal(REALERT_INTERVAL_MS, 24 * HOUR);

  const res = await workerEntry.fetch(new Request('https://watchdog.example.com/'));
  assert.equal(res.status, 404);
});

test('discovery probes MCP hosts via checkMcp and public hosts via checkDashboard with 10s timeout per target', async () => {
  const kv = createKv({ [CUSTOM_NAMES_KEY]: JSON.stringify({ 'pub.example.com': 'My Public App' }) });
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer, extra: { MCP_ONLY: 'only-mcp' } });

  const { fetchFn, calls } = createFetch({
    dns: [
      [rec('example.com', { type: 'A' }), rec('www.example.com'), rec('index.example.com'), rec('pub.example.com')],
      [rec('both.example.com'), rec('only-mcp.example.com'), rec('unproxied.example.com', { proxied: false })],
    ],
    access: [
      [
        { name: 'Both App', destinations: [{ uri: 'both.example.com' }] },
        { name: 'Both MCP', destinations: [{ uri: 'both.example.com/mcp' }] },
      ],
    ],
    responses: {
      'pub.example.com/': okDashboard,
      'both.example.com/mcp': okMcp,
      'only-mcp.example.com/mcp': okMcp,
    },
  });

  const timeouts = [];
  const origTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    timeouts.push(ms);
    return origTimeout.call(AbortSignal, ms);
  };

  try {
    const summary = await runWatchdog(env, fetchFn, BASE_TIME, logger);
    assert.equal(summary.totalHosts, 3);
    assert.equal(summary.upCount, 3);
    assert.equal(summary.downCount, 0);
    assert.equal(summary.unmonitorableCount, 0);
    assert.equal(mailer.sent.length, 0);
    assert.equal(kv.putCount, 0, 'healthy run with empty prior state should not write to KV');
    assert.equal(kv.readRaw(CUSTOM_NAMES_KEY), JSON.stringify({ 'pub.example.com': 'My Public App' }));

    const probedUrls = calls
      .filter((c) => !c.url.startsWith('https://api.cloudflare.com'))
      .map((c) => `${c.method} ${c.url}`)
      .sort();
    assert.deepEqual(probedUrls, [
      'GET https://pub.example.com/',
      'POST https://both.example.com/mcp',
      'POST https://only-mcp.example.com/mcp',
    ]);
    // All 3 target probes (plus Cloudflare listAll calls) use 10_000ms
    assert.ok(timeouts.length >= 3);
    assert.ok(timeouts.every((ms) => ms === 10_000));
  } finally {
    AbortSignal.timeout = origTimeout;
  }
});

test('access-only hosts never alert and are listed as unmonitorable in run log unless service token makes check real', async () => {
  const kv = createKv();
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer });

  const { fetchFn } = createFetch({
    dns: [[rec('priv.example.com'), rec('pub.example.com')]],
    access: [[{ name: 'Private App', destinations: [{ uri: 'priv.example.com' }] }]],
    responses: {
      'priv.example.com/': () => accessRedirect('priv.example.com'),
      'pub.example.com/': okDashboard,
    },
  });

  // Run 5 consecutive times: Access-only host must NEVER alert
  for (let i = 0; i < 5; i++) {
    const summary = await runWatchdog(env, fetchFn, BASE_TIME + i * 5 * MIN, logger);
    assert.deepEqual(summary.unmonitorable, ['priv.example.com']);
    assert.equal(summary.unmonitorableCount, 1);
    assert.equal(summary.downCount, 0);
    assert.equal(summary.hasServiceToken, false);
  }
  assert.equal(mailer.sent.length, 0);
  const lastLog = JSON.parse(logger.logs.at(-1));
  assert.deepEqual(lastLog.unmonitorable, ['priv.example.com']);

  // Now configure Service Token headers -> dashboard check becomes real and alerts after 3 failures
  const svcEnv = makeEnv({
    kv,
    mailer,
    extra: { CF_ACCESS_CLIENT_ID: 'svc-id.access', CF_ACCESS_CLIENT_SECRET: 'svc-secret' },
  });
  const { fetchFn: svcFetch } = createFetch({
    dns: [[rec('priv.example.com')]],
    access: [[{ name: 'Private App', destinations: [{ uri: 'priv.example.com' }] }]],
    responses: { 'priv.example.com/': down502 },
    expectServiceToken: true,
  });

  await runWatchdog(svcEnv, svcFetch, BASE_TIME + 30 * MIN, logger);
  await runWatchdog(svcEnv, svcFetch, BASE_TIME + 35 * MIN, logger);
  assert.equal(mailer.sent.length, 0);
  const third = await runWatchdog(svcEnv, svcFetch, BASE_TIME + 40 * MIN, logger);
  assert.equal(third.hasServiceToken, true);
  assert.equal(third.unmonitorableCount, 0);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, '[Watchdog] 1 app down: priv.example.com');
});

test('no email for 1 or 2 failures; resets cleanly on recovery; alerts on 3rd consecutive failure without touching custom-names', async () => {
  const kv = createKv({ [CUSTOM_NAMES_KEY]: JSON.stringify({ 'app.example.com': 'Custom' }) });
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer });

  let status = 'down';
  const { fetchFn } = createFetch({
    dns: [[rec('app.example.com')]],
    responses: {
      'app.example.com/': () => (status === 'up' ? okDashboard() : down502()),
    },
  });

  // 2 failures then recovery -> 0 emails total (no outage, no recovery)
  await runWatchdog(env, fetchFn, BASE_TIME, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 5 * MIN, logger);
  assert.equal(mailer.sent.length, 0);

  status = 'up';
  await runWatchdog(env, fetchFn, BASE_TIME + 10 * MIN, logger);
  assert.equal(mailer.sent.length, 0);

  // Now 3 consecutive failures -> 1 alert on the 3rd run
  status = 'down';
  await runWatchdog(env, fetchFn, BASE_TIME + 15 * MIN, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 20 * MIN, logger);
  assert.equal(mailer.sent.length, 0);

  const alertedRun = await runWatchdog(env, fetchFn, BASE_TIME + 25 * MIN, logger);
  assert.equal(alertedRun.actions.outageEmailSent, true);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, '[Watchdog] 1 app down: app.example.com');
  assert.equal(mailer.sent[0].to, 'owner@example.com');
  assert.equal(mailer.sent[0].from.email, DEFAULT_FROM_EMAIL);
  assert.match(mailer.sent[0].text, /app\.example\.com/);
  assert.match(mailer.sent[0].html, /app\.example\.com/);

  // KV custom-names key is completely untouched; state is stored under WATCHDOG_STATE_KEY
  assert.equal(kv.readRaw(CUSTOM_NAMES_KEY), JSON.stringify({ 'app.example.com': 'Custom' }));
  const stored = JSON.parse(kv.readRaw(WATCHDOG_STATE_KEY));
  assert.equal(stored.targets['app.example.com'].consecutiveFailures, 3);
  assert.equal(stored.targets['app.example.com'].alertedAt, BASE_TIME + 25 * MIN);
});

test('simultaneous failures (PC/tunnel death) group into ONE email naming count and first target, then ONE grouped recovery email', async () => {
  const kv = createKv();
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer, extra: { MCP_ONLY: 'delta' } });

  let allUp = false;
  const { fetchFn } = createFetch({
    dns: [[rec('charlie.example.com'), rec('alpha.example.com'), rec('beta.example.com'), rec('delta.example.com')]],
    access: [[{ name: 'Beta MCP', destinations: [{ uri: 'beta.example.com/mcp' }] }]],
    responses: {
      'alpha.example.com/': () => (allUp ? okDashboard() : down502()),
      'beta.example.com/mcp': () => (allUp ? okMcp() : down502()),
      'charlie.example.com/': () => (allUp ? okDashboard() : Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))),
      'delta.example.com/mcp': () => (allUp ? okMcp() : down502()),
    },
  });

  await runWatchdog(env, fetchFn, BASE_TIME, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 5 * MIN, logger);
  assert.equal(mailer.sent.length, 0);

  await runWatchdog(env, fetchFn, BASE_TIME + 10 * MIN, logger);
  assert.equal(mailer.sent.length, 1, 'simultaneous outage must send exactly ONE grouped email');
  assert.equal(mailer.sent[0].subject, '[Watchdog] 4 apps down: alpha.example.com (+3 more)');
  for (const host of ['alpha.example.com', 'beta.example.com', 'charlie.example.com', 'delta.example.com']) {
    assert.match(mailer.sent[0].text, new RegExp(host.replaceAll('.', '\\.')));
    assert.match(mailer.sent[0].html, new RegExp(host.replaceAll('.', '\\.')));
  }

  // All 4 recover 45 minutes after first failure
  allUp = true;
  await runWatchdog(env, fetchFn, BASE_TIME + 45 * MIN, logger);
  assert.equal(mailer.sent.length, 2, 'simultaneous recovery must send exactly ONE recovery email');
  assert.equal(mailer.sent[1].subject, '[Watchdog] 4 apps recovered: alpha.example.com (+3 more)');
  assert.match(mailer.sent[1].text, /downtime 45m/);

  // Next healthy run sends no duplicate recovery email
  await runWatchdog(env, fetchFn, BASE_TIME + 50 * MIN, logger);
  assert.equal(mailer.sent.length, 2);
});

test('24h re-alert suppression while still down, then exactly one recovery email with total downtime duration', async () => {
  const kv = createKv();
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer });

  let isUp = false;
  const { fetchFn } = createFetch({
    dns: [[rec('mcp.example.com')]],
    access: [[{ name: 'MCP', destinations: [{ uri: 'mcp.example.com/mcp' }] }]],
    responses: {
      'mcp.example.com/mcp': () => (isUp ? okMcp() : down502()),
    },
  });

  // Trigger initial alert at t=10m (firstFailedAt = BASE_TIME)
  await runWatchdog(env, fetchFn, BASE_TIME, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 5 * MIN, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 10 * MIN, logger);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, '[Watchdog] 1 app down: mcp.example.com');

  // Still down at +15m, +12h, +24h+5m (only 23h55m since alert at t=10m) -> suppressed
  await runWatchdog(env, fetchFn, BASE_TIME + 15 * MIN, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 12 * HOUR, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 10 * MIN + 24 * HOUR - 5 * MIN, logger);
  assert.equal(mailer.sent.length, 1, 'must not re-alert before 24h has elapsed');

  // At exactly +24h after initial alert -> 1 reminder email
  const reminderRun = await runWatchdog(env, fetchFn, BASE_TIME + 10 * MIN + 24 * HOUR, logger);
  assert.equal(reminderRun.actions.outageEmailSent, true);
  assert.equal(reminderRun.actions.outageEmailType, 'reminder');
  assert.equal(mailer.sent.length, 2);
  assert.equal(mailer.sent[1].subject, '[Watchdog] 1 app still down: mcp.example.com');

  // 5 minutes after reminder -> suppressed again
  await runWatchdog(env, fetchFn, BASE_TIME + 15 * MIN + 24 * HOUR, logger);
  assert.equal(mailer.sent.length, 2);

  // Recover at 25h 15m after first failure
  isUp = true;
  const recoveryRun = await runWatchdog(env, fetchFn, BASE_TIME + 25 * HOUR + 15 * MIN, logger);
  assert.equal(recoveryRun.actions.recoveryEmailSent, true);
  assert.equal(mailer.sent.length, 3);
  assert.equal(mailer.sent[2].subject, '[Watchdog] 1 app recovered: mcp.example.com');
  assert.match(mailer.sent[2].text, /downtime 1d 1h 15m/);
  assert.match(mailer.sent[2].html, /downtime 1d 1h 15m/);

  // Subsequent healthy runs do not re-send recovery email
  await runWatchdog(env, fetchFn, BASE_TIME + 25 * HOUR + 20 * MIN, logger);
  assert.equal(mailer.sent.length, 3);
});

test('partial recovery notes remaining down targets and transient email failure retries on next run', async () => {
  const kv = createKv();
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer });

  const state = { a: 'down', b: 'down' };
  const { fetchFn } = createFetch({
    dns: [[rec('a.example.com'), rec('b.example.com')]],
    responses: {
      'a.example.com/': () => (state.a === 'up' ? okDashboard() : down502()),
      'b.example.com/': () => (state.b === 'up' ? okDashboard() : down502()),
    },
  });

  // Fail email on the 3rd run so we verify retry behavior
  await runWatchdog(env, fetchFn, BASE_TIME, logger);
  await runWatchdog(env, fetchFn, BASE_TIME + 5 * MIN, logger);
  mailer.setFail(true);
  const failedSend = await runWatchdog(env, fetchFn, BASE_TIME + 10 * MIN, logger);
  assert.equal(failedSend.actions.outageEmailSent, false);
  assert.equal(mailer.sent.length, 0);

  // Next run succeeds in sending the outage email
  mailer.setFail(false);
  const retriedSend = await runWatchdog(env, fetchFn, BASE_TIME + 15 * MIN, logger);
  assert.equal(retriedSend.actions.outageEmailSent, true);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, '[Watchdog] 2 apps down: a.example.com (+1 more)');

  // Only a recovers at +30m
  state.a = 'up';
  await runWatchdog(env, fetchFn, BASE_TIME + 30 * MIN, logger);
  assert.equal(mailer.sent.length, 2);
  assert.equal(mailer.sent[1].subject, '[Watchdog] 1 app recovered: a.example.com');
  assert.match(mailer.sent[1].text, /Still down \(1\): b\.example\.com/);

  // b recovers at +60m
  state.b = 'up';
  await runWatchdog(env, fetchFn, BASE_TIME + 60 * MIN, logger);
  assert.equal(mailer.sent.length, 3);
  assert.equal(mailer.sent[2].subject, '[Watchdog] 1 app recovered: b.example.com');
  assert.match(mailer.sent[2].text, /downtime 1h/);
});

test('email config enforces @alerts.nickweseman.com sender and secret ALERT_TO_EMAIL recipient', () => {
  assert.deepEqual(resolveEmailConfig({ ALERT_TO_EMAIL: 'user@example.com' }), {
    from: 'watchdog@alerts.nickweseman.com',
    to: 'user@example.com',
  });
  assert.deepEqual(
    resolveEmailConfig({ ALERT_TO_EMAIL: 'user@example.com', ALERT_FROM_EMAIL: 'ops@alerts.nickweseman.com' }),
    { from: 'ops@alerts.nickweseman.com', to: 'user@example.com' },
  );
  assert.throws(() => resolveEmailConfig({}), /ALERT_TO_EMAIL/);
  assert.throws(() => resolveEmailConfig({ ALERT_TO_EMAIL: 'not-an-email' }), /ALERT_TO_EMAIL/);
  assert.throws(
    () => resolveEmailConfig({ ALERT_TO_EMAIL: 'user@example.com', ALERT_FROM_EMAIL: 'spoof@evil.com' }),
    /@alerts\.nickweseman\.com/,
  );
});

test('discovery failure aborts without mutating KV state or sending alerts', async () => {
  const kv = createKv();
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer });
  const { fetchFn } = createFetch({ dns: 'fail' });

  await assert.rejects(() => runWatchdog(env, fetchFn, BASE_TIME, logger), /Cloudflare API returned HTTP 403/);
  assert.equal(mailer.sent.length, 0);
  assert.equal(kv.putCount, 0);
});

test('formatDuration formats seconds, minutes, hours, and days cleanly', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(15 * MIN), '15m');
  assert.equal(formatDuration(90 * MIN), '1h 30m');
  assert.equal(formatDuration(24 * HOUR), '1d');
  assert.equal(formatDuration(25 * HOUR + 5 * MIN), '1d 1h 5m');
});

test('6-connection cap: hanging hosts do not starve or falsely fail healthy hosts queued behind them', async () => {
  const kv = createKv();
  const mailer = createMailer();
  const logger = createLogger();
  const env = makeEnv({ kv, mailer });

  const hangingHosts = Array.from({ length: 8 }, (_, i) => `hang${i}.example.com`);
  const healthyDash = 'ok-dash.example.com';
  const healthyMcp = 'ok-mcp.example.com';
  const allRecords = [...hangingHosts, healthyDash, healthyMcp].map((h) => rec(h));

  // Simulate Workers' 6-connection limit for outbound requests waiting on response headers.
  const WORKER_CONN_CAP = 6;
  let active = 0;
  let inFlightSubmitted = 0;
  let peakSubmitted = 0;
  let peakActive = 0;
  const queue = [];

  const waitForAbort = (signal) =>
    new Promise((_, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })),
        { once: true },
      );
    });

  const delayedResponse = (ms, responseFactory, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve(responseFactory());
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  const releaseSlot = () => {
    active -= 1;
    while (queue.length > 0 && active < WORKER_CONN_CAP) {
      const next = queue.shift();
      if (!next.cancelled) {
        next.start();
        break;
      }
    }
  };

  const acquireSlot = (signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      if (active < WORKER_CONN_CAP) {
        active += 1;
        peakActive = Math.max(peakActive, active);
        resolve();
        return;
      }
      const entry = {
        cancelled: false,
        start() {
          signal?.removeEventListener('abort', onAbort);
          active += 1;
          peakActive = Math.max(peakActive, active);
          resolve();
        },
      };
      const onAbort = () => {
        entry.cancelled = true;
        reject(signal.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(entry);
    });

  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === 'api.cloudflare.com') {
      if (u.pathname.endsWith('/dns_records')) return apiPage(allRecords, 1);
      return apiPage([{ name: 'OK MCP', destinations: [{ uri: `${healthyMcp}/mcp` }] }], 1);
    }

    inFlightSubmitted += 1;
    peakSubmitted = Math.max(peakSubmitted, inFlightSubmitted);
    try {
      await acquireSlot(init.signal);
      try {
        if (u.host === healthyDash) return await delayedResponse(15, okDashboard, init.signal);
        if (u.host === healthyMcp) return await delayedResponse(15, okMcp, init.signal);
        return await waitForAbort(init.signal);
      } finally {
        releaseSlot();
      }
    } finally {
      inFlightSubmitted -= 1;
    }
  };

  const requestedTimeouts = [];
  const origTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    requestedTimeouts.push(ms);
    return origTimeout.call(AbortSignal, 120);
  };

  try {
    for (let i = 0; i < 3; i++) {
      const summary = await runWatchdog(env, fetchFn, BASE_TIME + i * 5 * MIN, logger);
      assert.equal(summary.totalHosts, 10);
      assert.equal(summary.upCount, 2, `run ${i + 1}: both healthy hosts must remain up`);
      assert.equal(summary.downCount, 8, `run ${i + 1}: only the 8 hanging hosts should be down`);
      assert.deepEqual(
        summary.down.map((d) => d.host),
        hangingHosts,
      );
    }
  } finally {
    AbortSignal.timeout = origTimeout;
  }

  assert.ok(peakSubmitted <= MAX_CONCURRENT_PROBES, `expected at most ${MAX_CONCURRENT_PROBES} concurrent probes, saw ${peakSubmitted}`);
  assert.ok(peakActive <= WORKER_CONN_CAP);
  assert.ok(requestedTimeouts.every((ms) => ms === WATCHDOG_TIMEOUT_MS));
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].subject, '[Watchdog] 8 apps down: hang0.example.com (+7 more)');
  assert.doesNotMatch(mailer.sent[0].text, /ok-dash\.example\.com|ok-mcp\.example\.com/);
  assert.doesNotMatch(mailer.sent[0].html, /ok-dash\.example\.com|ok-mcp\.example\.com/);
});

function createPersistentFileKv(filePath, initial = {}) {
  writeFileSync(filePath, JSON.stringify(initial), 'utf8');
  let puts = 0;
  return {
    async get(key, type) {
      const data = JSON.parse(readFileSync(filePath, 'utf8'));
      const value = data[key];
      if (value == null) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(key, value) {
      puts += 1;
      const data = JSON.parse(readFileSync(filePath, 'utf8'));
      data[key] = String(value);
      writeFileSync(filePath, JSON.stringify(data), 'utf8');
    },
    readDiskRaw(key) {
      const data = JSON.parse(readFileSync(filePath, 'utf8'));
      return data[key];
    },
    get putCount() {
      return puts;
    },
  };
}

test('synthetic end-to-end via Worker scheduled(): KV persistence across ticks, 3-failure down alert, and recovery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-kv-'));
  const kvFile = join(dir, 'kv.json');
  const kv = createPersistentFileKv(kvFile, {
    [CUSTOM_NAMES_KEY]: JSON.stringify({ 'healthy.example.com': 'Healthy App' }),
  });
  const mailer = createMailer();
  const capturedLogs = [];

  let testHostStatus = 522;
  const { fetchFn } = createFetch({
    dns: [[rec('healthy.example.com'), rec('watchdog-test.example.com', { type: 'A' })]],
    responses: {
      'healthy.example.com/': okDashboard,
      'watchdog-test.example.com/': () =>
        testHostStatus === 200 ? okDashboard() : new Response('Connection timed out', { status: 522 }),
    },
  });

  const origFetch = globalThis.fetch;
  const origLog = console.log;
  globalThis.fetch = fetchFn;
  console.log = (msg) => capturedLogs.push(String(msg));

  try {
    // Tick 1 (0m): 1st failure persisted to disk KV, no email
    await workerEntry.scheduled({ scheduledTime: BASE_TIME }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 0);
    let persisted = JSON.parse(kv.readDiskRaw(WATCHDOG_STATE_KEY));
    assert.equal(persisted.targets['watchdog-test.example.com'].consecutiveFailures, 1);
    assert.equal(persisted.targets['watchdog-test.example.com'].firstFailedAt, BASE_TIME);
    assert.equal(persisted.targets['watchdog-test.example.com'].alertedAt, null);

    // Tick 2 (+5m): 2nd failure reads prior state from disk KV and increments to 2, no email
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 5 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 0);
    persisted = JSON.parse(kv.readDiskRaw(WATCHDOG_STATE_KEY));
    assert.equal(persisted.targets['watchdog-test.example.com'].consecutiveFailures, 2);
    assert.equal(persisted.targets['watchdog-test.example.com'].firstFailedAt, BASE_TIME);
    assert.equal(persisted.targets['watchdog-test.example.com'].alertedAt, null);

    // Tick 3 (+10m): 3rd consecutive failure sends down-alert email and persists alertedAt
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 10 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 1);
    assert.equal(mailer.sent[0].from.email, DEFAULT_FROM_EMAIL);
    assert.equal(mailer.sent[0].to, 'owner@example.com');
    assert.equal(mailer.sent[0].subject, '[Watchdog] 1 app down: watchdog-test.example.com');
    assert.match(mailer.sent[0].text, /watchdog-test\.example\.com.*HTTP 522.*3 consecutive failures/);
    persisted = JSON.parse(kv.readDiskRaw(WATCHDOG_STATE_KEY));
    assert.equal(persisted.targets['watchdog-test.example.com'].consecutiveFailures, 3);
    assert.equal(persisted.targets['watchdog-test.example.com'].alertedAt, BASE_TIME + 10 * MIN);
    assert.equal(persisted.targets['watchdog-test.example.com'].lastAlertedAt, BASE_TIME + 10 * MIN);

    // Tick 4 (+15m): host recovers -> recovery email sent with downtime duration, KV cleared
    testHostStatus = 200;
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 15 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 2);
    assert.equal(mailer.sent[1].subject, '[Watchdog] 1 app recovered: watchdog-test.example.com');
    assert.match(mailer.sent[1].text, /watchdog-test\.example\.com.*downtime 15m/);
    persisted = JSON.parse(kv.readDiskRaw(WATCHDOG_STATE_KEY));
    assert.deepEqual(persisted, { version: 1, targets: {} });

    // Tick 5 (+20m): stays healthy -> zero extra emails and zero redundant KV writes
    const putsAfterRecovery = kv.putCount;
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 20 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 2);
    assert.equal(kv.putCount, putsAfterRecovery);

    // custom-names key in the same KV namespace was never touched
    assert.equal(kv.readDiskRaw(CUSTOM_NAMES_KEY), JSON.stringify({ 'healthy.example.com': 'Healthy App' }));

    // Every tick emitted a structured watchdog_run JSON log
    const runLogs = capturedLogs.map((line) => JSON.parse(line));
    assert.equal(runLogs.length, 5);
    assert.ok(runLogs.every((entry) => entry.event === 'watchdog_run'));
    assert.equal(runLogs[2].actions.outageEmailSent, true);
    assert.equal(runLogs[3].actions.recoveryEmailSent, true);
    assert.equal(runLogs[4].actions.stateWritten, false);
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('synthetic end-to-end via Worker scheduled(): DNS removal prunes alerted and pending hosts from KV without spurious recovery email', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-prune-'));
  const kvFile = join(dir, 'kv.json');
  const kv = createPersistentFileKv(kvFile, {
    [CUSTOM_NAMES_KEY]: JSON.stringify({ 'healthy.example.com': 'Healthy App' }),
  });
  const mailer = createMailer();
  const capturedLogs = [];

  let dnsRecords = [rec('healthy.example.com'), rec('watchdog-test.example.com', { type: 'A' })];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === 'api.cloudflare.com') {
      assert.equal(init.headers?.Authorization, 'Bearer secret-api-token');
      return apiPage(u.pathname.endsWith('/dns_records') ? dnsRecords : [], 1);
    }
    if (u.host === 'healthy.example.com') return okDashboard();
    if (u.host === 'watchdog-test.example.com' || u.host === 'ephemeral.example.com') {
      return new Response('Connection timed out', { status: 522 });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };

  const origFetch = globalThis.fetch;
  const origLog = console.log;
  globalThis.fetch = fetchFn;
  console.log = (msg) => capturedLogs.push(String(msg));

  try {
    // Ticks 1-2: watchdog-test accumulates 2 failures in persistent KV
    await workerEntry.scheduled({ scheduledTime: BASE_TIME }, makeEnv({ kv, mailer }));
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 5 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 0);

    // Tick 3: watchdog-test hits 3rd failure (alert sent); ephemeral fails 1st time (pending)
    dnsRecords = [
      rec('healthy.example.com'),
      rec('watchdog-test.example.com', { type: 'A' }),
      rec('ephemeral.example.com', { type: 'A' }),
    ];
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 10 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 1);
    assert.equal(mailer.sent[0].subject, '[Watchdog] 1 app down: watchdog-test.example.com');
    let persisted = JSON.parse(kv.readDiskRaw(WATCHDOG_STATE_KEY));
    assert.equal(persisted.targets['watchdog-test.example.com'].consecutiveFailures, 3);
    assert.equal(persisted.targets['ephemeral.example.com'].consecutiveFailures, 1);

    // Tick 4: both temporary DNS records are deleted -> pruned from KV, no spurious recovery email
    dnsRecords = [rec('healthy.example.com')];
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 15 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 1, 'deleting a DNS record must not send a spurious recovery email');
    persisted = JSON.parse(kv.readDiskRaw(WATCHDOG_STATE_KEY));
    assert.deepEqual(persisted, { version: 1, targets: {} });

    // Tick 5: subsequent healthy tick writes nothing to KV
    const putsAfterPrune = kv.putCount;
    await workerEntry.scheduled({ scheduledTime: BASE_TIME + 20 * MIN }, makeEnv({ kv, mailer }));
    assert.equal(mailer.sent.length, 1);
    assert.equal(kv.putCount, putsAfterPrune);
    assert.equal(kv.readDiskRaw(CUSTOM_NAMES_KEY), JSON.stringify({ 'healthy.example.com': 'Healthy App' }));

    const runLogs = capturedLogs.map((line) => JSON.parse(line));
    assert.equal(runLogs[3].totalHosts, 1);
    assert.equal(runLogs[3].upCount, 1);
    assert.equal(runLogs[3].downCount, 0);
    assert.equal(runLogs[3].actions.recoveryEmailSent, false);
    assert.equal(runLogs[3].actions.stateWritten, true);
    assert.equal(runLogs[4].actions.stateWritten, false);
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
    rmSync(dir, { recursive: true, force: true });
  }
});
