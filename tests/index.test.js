import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_CONCURRENT_PROBES } from '../src/concurrency.js';
import { hostsFromDns, mcpHostsFromAccess, namesFromAccess, tidyName, titleFromHtml } from '../src/discover.js';
import { handle } from '../src/handle.js';
import { checkDashboard, checkMcp, handleHealthCheck } from '../src/health.js';
import { llmsByHost } from '../src/llms.js';
import { CUSTOM_NAMES_KEY, handleNameUpdate, isValidHost } from '../src/names.js';

const env = { CF_API_TOKEN: 't0ken', CF_ACCOUNT_ID: 'acct', CF_ZONE_ID: 'zone', SITE_HOST: 'index.example.com' };
const rec = (name, extra) => ({ type: 'CNAME', name, proxied: true, ...extra });
const json = (result, total_pages = 1) => Response.json({ success: true, result, result_info: { total_pages } });

function fakeFetch({ dns = [[]], access = [[]], pages = {}, mcp = {}, llms = [] }) {
  return async (url, init) => {
    const u = new URL(url);
    if (u.host === 'api.cloudflare.com') {
      assert.equal(init.headers.Authorization, 'Bearer t0ken');
      if (u.pathname.endsWith('/graphql')) {
        if (llms === 'fail') return Response.json({ data: null, errors: [{ message: 'not authorized' }] });
        const rows = llms.map(([host, userAgent]) => ({ dimensions: { clientRequestHTTPHost: host, userAgent } }));
        return Response.json({ data: { viewer: { zones: [{ d0: rows.slice(0, 1), d1: rows.slice(1) }] } }, errors: null });
      }
      const set = u.pathname.endsWith('/dns_records') ? dns : access;
      if (set === 'fail') return new Response('no', { status: 403 });
      return json(set[Number(u.searchParams.get('page')) - 1], set.length);
    }
    assert.equal(init.headers, undefined, 'the token must never go to a listed site');
    if (u.pathname === '/mcp') {
      assert.equal(init.method, 'POST');
      if (!(u.host in mcp)) throw new Error('unreachable');
      return mcp[u.host];
    }
    if (!(u.host in pages)) throw new Error('unreachable');
    return new Response(pages[u.host], { headers: { 'content-type': 'text/html' } });
  };
}

test('DNS filter drops apex, www, itself, unproxied, wildcard and non-web records', () => {
  const records = [
    rec('example.com', { type: 'A' }), rec('www.example.com'), rec('index.example.com'), rec('*.example.com'),
    rec('mail.example.com', { proxied: false }), rec('_dmarc.example.com', { type: 'TXT' }),
    rec('one.example.com', { type: 'A' }), rec('one.example.com', { type: 'AAAA' }), rec('two.example.com'),
  ];
  assert.deepEqual(hostsFromDns(records, env.SITE_HOST), ['one.example.com', 'two.example.com']);
});

test('Access names come only from apps covering the whole host', () => {
  const names = namesFromAccess([
    { name: 'One MCP', destinations: [{ uri: 'one.example.com/mcp' }] },
    { name: 'App One', destinations: [{ uri: 'one.example.com' }] },
    { name: 'App Two', domain: 'two.example.com/' },
    { name: 'No host' },
  ]);
  assert.deepEqual([...names], [['one.example.com', 'App One'], ['two.example.com', 'App Two']]);
});

test('installed apps get their own section with a link and no health check', async () => {
  const fetchFn = fakeFetch({ dns: [[rec('one.example.com')]], pages: { 'one.example.com': '<title>One</title>' } });
  const page = async (INSTALL_APPS) => (await handle({ ...env, INSTALL_APPS }, fetchFn, 'b')).text();
  const html = await page(JSON.stringify([
    { name: 'Zed <b>', kind: 'APK', url: 'https://code.example.org/zed' },
    { name: 'Alpha', kind: 'IPA', url: 'https://code.example.org/alpha?a=1&b=2' },
  ]));
  const section = html.slice(html.indexOf('data-section="install"'));
  assert.ok(section.indexOf('Alpha') < section.indexOf('Zed &#60;b&#62;'), 'sorted and escaped');
  assert.match(section, /href="https:\/\/code\.example\.org\/alpha\?a=1&#38;b=2"/);
  assert.doesNotMatch(section, /health-dot|data-host|edit-btn/);
  assert.match(html, /1 app · 2 to install/);

  assert.doesNotMatch(await page(undefined), /data-section="install"|INSTALL_APPS/);
  assert.match(await page('{broken'), /could not be read from the INSTALL_APPS setting/);
  const partly = await page(JSON.stringify([{ name: 'Bad', url: 'javascript:alert(1)' }, { name: 'Good', url: 'https://code.example.org/' }]));
  assert.match(partly, /could not be read/);
  assert.match(partly, /Good/);
  assert.doesNotMatch(partly, /javascript:/);
});

test('names and titles are tidied', () => {
  assert.equal(tidyName('my-app'), 'My app');
  assert.equal(tidyName('TV Thing'), 'TV Thing');
  assert.equal(titleFromHtml('<title>\n A &amp; B </title>'), 'A & B');
  assert.equal(titleFromHtml('<p>none</p>'), '');
});

test('a new DNS record appears with no other change, across API pages', async () => {
  const fetchFn = fakeFetch({
    dns: [[rec('one.example.com')], [rec('brand-new.example.com'), rec('two.example.com')]],
    access: [[{ name: 'Zebra', destinations: [{ uri: 'one.example.com' }] }]],
    pages: { 'two.example.com': '<title>Middle</title>' },
  });
  const res = await handle(env, fetchFn, 'abc1234');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control'), /no-store/);
  assert.deepEqual([...html.matchAll(/class="name">([^<]*)/g)].map((m) => m[1]), ['Brand new', 'Middle', 'Zebra']);
  assert.match(html, /href="https:\/\/brand-new\.example\.com\/"/);
  assert.match(html, /Build abc1234/);
  assert.doesNotMatch(html, /t0ken/);
});

test('names are escaped', async () => {
  const access = [[{ name: '<img src=x>', destinations: [{ uri: 'one.example.com' }] }]];
  const html = await (await handle(env, fakeFetch({ dns: [[rec('one.example.com')]], access }), 'b')).text();
  assert.doesNotMatch(html, /<img/);
});

test('Access failure still lists every site and says names are missing', async () => {
  const res = await handle(env, fakeFetch({ dns: [[rec('one.example.com')]], access: 'fail' }), 'b');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /names could not be loaded/);
  assert.match(html, />One</);
});

test('DNS failure is a visible error, not an empty list', async () => {
  const res = await handle(env, fakeFetch({ dns: 'fail' }), 'b');
  assert.equal(res.status, 502);
  assert.match(await res.text(), /did not return the list/);
});

test('MCP-only apps get their own section with a /mcp copy button and no link', async () => {
  const fetchFn = fakeFetch({ dns: [[rec('one.example.com'), rec('two.example.com')]] });
  const html = await (await handle({ ...env, MCP_ONLY: ' Two , ' }, fetchFn, 'b')).text();
  const [dashboards, mcp] = html.split('<h2>MCP only</h2>');
  assert.match(dashboards, /<h2>Dashboards<\/h2>.*href="https:\/\/one\.example\.com\/"/s);
  assert.doesNotMatch(dashboards, /two\.example/);
  assert.doesNotMatch(mcp, />two\.example\.com\/mcp</);
  assert.match(mcp, /class="sub">two</);
  assert.match(mcp, /data-copy="https:\/\/two\.example\.com\/mcp"[^>]*>.*<span class="copy-label">\/mcp<\/span>/);
  assert.doesNotMatch(mcp, /href=/);
});

test('with no MCP-only setting everything is a dashboard', async () => {
  const html = await (await handle(env, fakeFetch({ dns: [[rec('one.example.com')]] }), 'b')).text();
  assert.doesNotMatch(html, /MCP only/);
});

test('MCP hosts come from Access apps on the /mcp path', () => {
  const hosts = mcpHostsFromAccess([
    { name: 'One MCP', destinations: [{ uri: 'one.example.com/mcp' }, { uri: 'one.example.com/oauth/token' }] },
    { name: 'Two', domain: 'two.example.com' },
    { name: 'Three', domain: 'three.example.com/mcp-docs' },
    { name: 'No host' },
  ]);
  assert.deepEqual([...hosts], ['one.example.com']);
});

test('dashboards with MCP are marked, from Access or from a Bearer challenge', async () => {
  const challenge = (status, value) => new Response('', { status, headers: { 'www-authenticate': value } });
  const fetchFn = fakeFetch({
    dns: [['access', 'bearer', 'login', 'plain', 'down'].map((s) => rec(`${s}.example.com`))],
    access: [[{ name: 'x', destinations: [{ uri: 'access.example.com/mcp' }] }]],
    mcp: {
      'bearer.example.com': challenge(401, 'Bearer resource_metadata="https://bearer.example.com/x"'),
      'login.example.com': challenge(302, 'Cloudflare-Access resource_metadata="https://login.example.com/x"'),
      'plain.example.com': new Response('<title>Plain</title>'),
    },
  });
  const html = await (await handle(env, fetchFn, 'b')).text();
  const marked = [...html.matchAll(/class="name">([^<]*)<(?:(?!<\/li>).)*badge-mcp">MCP</g)].map((m) => m[1]);
  assert.deepEqual(marked, ['Access', 'Bearer']);
  assert.equal([...html.matchAll(/<li class="card\b/g)].length, 5);
  assert.match(html, /data-copy="https:\/\/access\.example\.com\/mcp"/);
  assert.match(html, /data-copy="https:\/\/bearer\.example\.com\/mcp"/);
  assert.doesNotMatch(html, /data-copy="https:\/\/plain\.example\.com\/mcp"/);
});

test('AI apps are listed per app, once each, and only where there is MCP', async () => {
  const fetchFn = fakeFetch({
    dns: [[rec('one.example.com'), rec('two.example.com'), rec('plain.example.com')]],
    access: [[{ name: 'x', destinations: [{ uri: 'one.example.com/mcp' }] }]],
    llms: [
      ['one.example.com', 'Muse/1.0'], ['one.example.com', 'Google'], ['one.example.com', 'Claude-User'],
      ['one.example.com', 'claude-code/2.0'], ['one.example.com', 'curl/8.0'], ['two.example.com', 'Google'],
      ['plain.example.com', 'Google'],
    ],
  });
  const html = await (await handle({ ...env, MCP_ONLY: 'two' }, fetchFn, 'b')).text();
  const perCard = [...html.matchAll(/<li class="card\b[\s\S]*?<\/li>/g)].map((m) => ({
    name: /class="name">([^<]*)/.exec(m[0])[1],
    llms: [...m[0].matchAll(/badge-llm"[^>]*>([^<]*)/g)].map((x) => x[1]),
  }));
  assert.deepEqual(perCard, [
    { name: 'One', llms: ['Claude', 'Gemini', 'Meta Muse'] },
    { name: 'Plain', llms: [] },
    { name: 'Two', llms: ['Gemini'] },
  ]);
  assert.match(html, /data-filter="claude"/);
  assert.match(html, /data-filter="gemini"/);
  assert.match(html, /data-filter="meta-muse"/);
});

test('analytics failure keeps the list and says AI apps are missing', async () => {
  const res = await handle(env, fakeFetch({ dns: [[rec('one.example.com')]], llms: 'fail' }), 'b');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /did not say which AI apps/);
  assert.match(html, />One</);
});

test('a single analytics timeout is retried once, and a lasting failure stops after two tries', async () => {
  const run = async (failures) => {
    let calls = 0;
    const inner = fakeFetch({
      dns: [[rec('one.example.com')]],
      access: [[{ name: 'x', destinations: [{ uri: 'one.example.com/mcp' }] }]],
      llms: [['one.example.com', 'Claude-User']],
    });
    const fetchFn = async (url, init) => {
      if (url.endsWith('/graphql') && ++calls <= failures) throw new DOMException('timed out', 'TimeoutError');
      return inner(url, init);
    };
    const html = await (await handle(env, fetchFn, 'b')).text();
    return { calls, html };
  };
  const once = await run(1);
  assert.equal(once.calls, 2);
  assert.match(once.html, /badge-llm"[^>]*>Claude/);
  assert.doesNotMatch(once.html, /did not say which AI apps/);
  const lasting = await run(Infinity);
  assert.equal(lasting.calls, 2);
  assert.match(lasting.html, /did not say which AI apps/);
});

test('CSP permits self script and connect-src and cache-busts app.js with the build sha', async () => {
  const res = await handle(env, fakeFetch({ dns: [[rec('one.example.com')]] }), 'abc1234');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /connect-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  const html = await res.text();
  assert.match(html, /<script src="\/app\.js\?v=abc1234" defer><\/script>/);
  assert.doesNotMatch(html, /class="edit-btn"/);
});

function fakeKv(initial = {}, { failGet = false, failPut = false } = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key, type) {
      if (failGet) throw new Error('kv down');
      const val = store.get(key);
      if (val == null) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, val) {
      if (failPut) throw new Error('kv write failed');
      store.set(key, val);
    },
    readRaw(key) {
      return store.get(key);
    },
  };
}

test('custom names from KV override detected names, preserve casing, and enable edit buttons', async () => {
  const NAMES = fakeKv({
    [CUSTOM_NAMES_KEY]: JSON.stringify({ 'one.example.com': 'n8n', 'two.example.com': 'Aardvark' }),
  });
  const fetchFn = fakeFetch({
    dns: [[rec('one.example.com'), rec('two.example.com'), rec('three.example.com')]],
    access: [[{ name: 'Original One', destinations: [{ uri: 'one.example.com' }] }]],
  });
  const html = await (await handle({ ...env, NAMES }, fetchFn, 'b')).text();
  assert.deepEqual([...html.matchAll(/class="name">([^<]*)/g)].map((m) => m[1]), ['Aardvark', 'n8n', 'Three']);
  assert.match(html, /data-host="one\.example\.com"[^>]*data-default-name="Original One"[^>]*data-custom="true"/);
  assert.match(html, /data-host="three\.example\.com"[^>]*data-default-name="Three"[^>]*data-custom="false"/);
  assert.equal([...html.matchAll(/class="edit-btn"/g)].length, 3);
});

test('KV read failure still lists all sites with default names and shows a warning', async () => {
  const NAMES = fakeKv({}, { failGet: true });
  const fetchFn = fakeFetch({ dns: [[rec('one.example.com')]] });
  const res = await handle({ ...env, NAMES }, fetchFn, 'b');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Custom names could not be loaded/);
  assert.match(html, /class="name">One</);
});

test('handleNameUpdate saves, resets, and validates custom names', async () => {
  const NAMES = fakeKv();
  const makeReq = (method, body, headers = { 'x-requested-with': 'fetch' }) =>
    new Request('https://index.example.com/api/names', {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  // Missing KV binding -> 503
  assert.equal((await handleNameUpdate(makeReq('PUT', { host: 'one.example.com', name: 'Hi' }), env)).status, 503);

  // Missing CSRF header -> 403
  assert.equal(
    (await handleNameUpdate(makeReq('PUT', { host: 'one.example.com', name: 'Hi' }, {}), { ...env, NAMES })).status,
    403,
  );

  // Invalid host / outside zone -> 400
  assert.equal(
    (await handleNameUpdate(makeReq('PUT', { host: 'evil.other.com', name: 'Hi' }), { ...env, NAMES })).status,
    400,
  );
  assert.equal(
    (await handleNameUpdate(makeReq('PUT', { host: 'index.example.com', name: 'Hi' }), { ...env, NAMES })).status,
    400,
  );

  // Too long -> 400
  assert.equal(
    (await handleNameUpdate(makeReq('PUT', { host: 'one.example.com', name: 'a'.repeat(61) }), { ...env, NAMES })).status,
    400,
  );

  // Valid PUT trims whitespace and saves
  const saveRes = await handleNameUpdate(makeReq('PUT', { host: 'one.example.com', name: '  My   App  ' }), {
    ...env,
    NAMES,
  });
  assert.equal(saveRes.status, 200);
  assert.deepEqual(await saveRes.json(), { ok: true, host: 'one.example.com', name: 'My App' });
  assert.deepEqual(JSON.parse(NAMES.readRaw(CUSTOM_NAMES_KEY)), { 'one.example.com': 'My App' });

  // Empty PUT resets/deletes
  const resetRes = await handleNameUpdate(makeReq('PUT', { host: 'one.example.com', name: '   ' }), { ...env, NAMES });
  assert.equal(resetRes.status, 200);
  assert.deepEqual(await resetRes.json(), { ok: true, host: 'one.example.com', name: null });
  assert.deepEqual(JSON.parse(NAMES.readRaw(CUSTOM_NAMES_KEY)), {});

  // DELETE also resets
  await handleNameUpdate(makeReq('PUT', { host: 'two.example.com', name: 'Two Custom' }), { ...env, NAMES });
  const delRes = await handleNameUpdate(makeReq('DELETE', { host: 'two.example.com' }), { ...env, NAMES });
  assert.equal(delRes.status, 200);
  assert.deepEqual(JSON.parse(NAMES.readRaw(CUSTOM_NAMES_KEY)), {});
});

test('checkDashboard classifies up, down, Access redirects, and timeouts without leaking API token', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, init });
    assert.equal(init.headers, undefined, 'no headers should be sent without a Service Token');
    const host = new URL(url).host;
    if (host === 'ok.example.com') return new Response('ok', { status: 200 });
    if (host === 'app-redir.example.com') return new Response('', { status: 302, headers: { location: '/login' } });
    if (host === 'access.example.com') {
      return new Response('', {
        status: 302,
        headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/access.example.com' },
      });
    }
    if (host === 'down.example.com') return new Response('bad gateway', { status: 502 });
    if (host === 'timeout.example.com') {
      const err = new Error('aborted');
      err.name = 'TimeoutError';
      throw err;
    }
    throw new Error('connect failed');
  };

  assert.equal((await checkDashboard('ok.example.com', env, fetchFn)).status, 'up');
  assert.equal((await checkDashboard('app-redir.example.com', env, fetchFn)).status, 'up');
  assert.equal((await checkDashboard('access.example.com', env, fetchFn)).status, 'access');
  assert.deepEqual(await checkDashboard('down.example.com', env, fetchFn), {
    status: 'down',
    code: 502,
    detail: 'HTTP 502',
  });
  assert.deepEqual(await checkDashboard('timeout.example.com', env, fetchFn), {
    status: 'down',
    detail: 'Timed out',
  });
  assert.deepEqual(await checkDashboard('offline.example.com', env, fetchFn), {
    status: 'down',
    detail: 'Unreachable',
  });
  assert.equal(seen.length, 6);
});

test('checkDashboard forwards Service Token headers when configured, never CF_API_TOKEN', async () => {
  let capturedHeaders;
  const fetchFn = async (_url, init) => {
    capturedHeaders = init.headers;
    return new Response('ok', { status: 200 });
  };
  const envWithToken = {
    ...env,
    CF_ACCESS_CLIENT_ID: 'svc-id.access',
    CF_ACCESS_CLIENT_SECRET: 'svc-secret',
  };
  const res = await checkDashboard('priv.example.com', envWithToken, fetchFn);
  assert.equal(res.status, 'up');
  assert.deepEqual(capturedHeaders, {
    'CF-Access-Client-Id': 'svc-id.access',
    'CF-Access-Client-Secret': 'svc-secret',
  });
});

test('checkMcp detects up via 401 Bearer without any token, and down on 502/timeout', async () => {
  const fetchFn = async (url, init) => {
    assert.equal(init.method, 'POST');
    assert.equal(init.headers, undefined, 'MCP health check must not send any token');
    const host = new URL(url).host;
    if (host === 'up.example.com') {
      return new Response('', {
        status: 401,
        headers: { 'www-authenticate': 'Bearer resource_metadata="https://up.example.com/.well-known/oauth-protected-resource"' },
      });
    }
    if (host === 'down.example.com') return new Response('', { status: 502 });
    if (host === 'gated.example.com') {
      return new Response('', {
        status: 302,
        headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/gated.example.com' },
      });
    }
    throw new Error('ECONNREFUSED');
  };

  assert.equal((await checkMcp('up.example.com', fetchFn)).status, 'up');
  assert.equal((await checkMcp('down.example.com', fetchFn)).status, 'down');
  assert.equal((await checkMcp('gated.example.com', fetchFn)).status, 'access');
  assert.equal((await checkMcp('dead.example.com', fetchFn)).status, 'down');
});

test('handleHealthCheck validates requests, filters invalid hosts, and probes dashboard + MCP targets', async () => {
  const makeReq = (body, headers = { 'x-requested-with': 'fetch' }) =>
    new Request('https://index.example.com/api/health', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  // Missing CSRF header -> 403
  assert.equal((await handleHealthCheck(makeReq({ targets: [] }, {}), env, async () => {})).status, 403);
  // Invalid body -> 400
  assert.equal((await handleHealthCheck(makeReq('not-json'), env, async () => {})).status, 400);
  assert.equal((await handleHealthCheck(makeReq({}), env, async () => {})).status, 400);

  const probed = [];
  const fetchFn = async (url) => {
    const u = new URL(url);
    probed.push(`${u.host}${u.pathname}`);
    if (u.pathname === '/mcp') {
      return u.host === 'both.example.com'
        ? new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer' } })
        : new Response('', { status: 502 });
    }
    if (u.host === 'pub.example.com') return new Response('ok', { status: 200 });
    return new Response('', {
      status: 302,
      headers: { location: 'https://team.cloudflareaccess.com/cdn-cgi/access/login/both.example.com' },
    });
  };

  const res = await handleHealthCheck(
    makeReq({
      targets: [
        { host: 'pub.example.com', dashboard: true, mcp: false },
        { host: 'both.example.com', dashboard: true, mcp: true },
        { host: 'onlymcp.example.com', dashboard: false, mcp: true },
        { host: 'evil.other.com', dashboard: true, mcp: true },
        { host: 'index.example.com', dashboard: true, mcp: false },
      ],
    }),
    env,
    fetchFn,
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.hasServiceToken, false);
  assert.deepEqual(Object.keys(data.results).sort(), ['both.example.com', 'onlymcp.example.com', 'pub.example.com']);
  assert.equal(data.results['pub.example.com'].dashboard.status, 'up');
  assert.equal(data.results['pub.example.com'].mcp, undefined);
  assert.equal(data.results['both.example.com'].dashboard.status, 'access');
  assert.equal(data.results['both.example.com'].mcp.status, 'up');
  assert.equal(data.results['onlymcp.example.com'].dashboard, undefined);
  assert.equal(data.results['onlymcp.example.com'].mcp.status, 'down');
  assert.equal(probed.some((p) => p.includes('evil.other.com') || p.includes('index.example.com')), false);
});

test('isValidHost and hostsFromDns fail closed on missing SITE_HOST, handle mixed case, and reject malformed labels', () => {
  assert.equal(isValidHost('app.example.com', undefined), false);
  assert.equal(isValidHost('app.example.com', ''), false);
  assert.equal(isValidHost('app.example.com', 'localhost'), false);
  assert.equal(isValidHost('..example.com', 'index.example.com'), false);
  assert.equal(isValidHost('.example.com', 'index.example.com'), false);
  assert.equal(isValidHost('a..b.example.com', 'index.example.com'), false);
  assert.equal(isValidHost('-bad.example.com', 'index.example.com'), false);
  assert.equal(isValidHost('bad-.example.com', 'index.example.com'), false);
  assert.equal(isValidHost('app.example.com', ' Index.Example.COM '), true);

  const records = [
    rec('one.example.com'),
    rec('..example.com'),
    rec('-bad.example.com'),
    rec('Index.Example.com'),
  ];
  assert.deepEqual(hostsFromDns(records, ' Index.Example.COM '), ['one.example.com']);
});

test('handleHealthCheck fails closed when SITE_HOST is missing so Service Token is never leaked', async () => {
  let called = false;
  const fetchFn = async () => {
    called = true;
    return new Response('ok');
  };
  const req = new Request('https://index.example.com/api/health', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ targets: [{ host: 'attacker.evil.com', dashboard: true, mcp: false }] }),
  });
  const res = await handleHealthCheck(
    req,
    { CF_ACCESS_CLIENT_ID: 'svc-id', CF_ACCESS_CLIENT_SECRET: 'svc-secret' },
    fetchFn,
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.results, {});
  assert.equal(called, false);
});

test('non-MCP cards do not expose AI client tokens in data-llms or data-search', async () => {
  const fetchFn = fakeFetch({
    dns: [[rec('mcp-app.example.com'), rec('plain.example.com')]],
    access: [[{ name: 'MCP App', destinations: [{ uri: 'mcp-app.example.com/mcp' }] }]],
    llms: [
      ['mcp-app.example.com', 'Google'],
      ['plain.example.com', 'Google'],
    ],
  });
  const html = await (await handle(env, fetchFn, 'b')).text();
  const plainCard = /<li class="card\b[^>]*data-host="plain\.example\.com"[^>]*>/.exec(html)?.[0] ?? '';
  assert.ok(plainCard, 'expected plain card to render');
  assert.match(plainCard, /data-mcp="false"/);
  assert.match(plainCard, /data-llms=""/);
  assert.doesNotMatch(plainCard, /data-search="[^"]*gemini/i);
});

test('handleNameUpdate normalizes mixed-case KV keys on reset and rename', async () => {
  const NAMES = fakeKv({
    [CUSTOM_NAMES_KEY]: JSON.stringify({ 'One.Example.COM': 'Old Name' }),
  });
  const delReq = new Request('https://index.example.com/api/names', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ host: 'one.example.com' }),
  });
  const res = await handleNameUpdate(delReq, { ...env, NAMES });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(NAMES.readRaw(CUSTOM_NAMES_KEY)), {});
});

test('titleFromHtml handles common HTML entities and ignores non-title tags', () => {
  assert.equal(titleFromHtml('<titlebar>Wrong</titlebar><title>Nick&#x27;s &amp; Muse&apos;s&nbsp;App &AMP; Co</title>'), "Nick's & Muse's App & Co");
});

test('llmsByHost ignores null buckets or incomplete dimensions and cancels unread error bodies', async () => {
  let cancelled = false;
  let attempts = 0;
  const fetchFn = async () => {
    attempts++;
    if (attempts === 1) {
      return {
        ok: false,
        status: 503,
        body: { cancel: async () => { cancelled = true; } },
      };
    }
    return Response.json({
      data: {
        viewer: {
          zones: [{
            d0: null,
            d1: [{ dimensions: null }, { dimensions: { clientRequestHTTPHost: 'app.example.com', userAgent: 'Google' } }],
          }],
        },
      },
      errors: null,
    });
  };
  const map = await llmsByHost(env, fetchFn, Date.now());
  assert.equal(attempts, 2);
  assert.equal(cancelled, true);
  assert.deepEqual(map.get('app.example.com'), ['Gemini']);
});

test('discover cancels unread response bodies and caps concurrent outbound probes to 6', async () => {
  const hosts = Array.from({ length: 10 }, (_, i) => `app${i}.example.com`);
  let inFlight = 0;
  let peakInFlight = 0;
  let uncancelledBodies = 0;

  const makeTrackedResponse = (body, init) => {
    uncancelledBodies++;
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        uncancelledBodies--;
      }
    };
    return {
      ok: (init?.status ?? 200) >= 200 && (init?.status ?? 200) < 300,
      status: init?.status ?? 200,
      headers: new Headers(init?.headers),
      body: { cancel: async () => { finish(); } },
      async text() {
        finish();
        return body;
      },
    };
  };

  const fetchFn = async (url, init) => {
    const u = new URL(url);
    if (u.host === 'api.cloudflare.com') {
      if (u.pathname.endsWith('/graphql')) {
        return Response.json({ data: { viewer: { zones: [{ d0: [] }] } }, errors: null });
      }
      if (u.pathname.endsWith('/dns_records')) return json(hosts.map((h) => rec(h)));
      return json([]);
    }
    inFlight++;
    peakInFlight = Math.max(peakInFlight, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 15));
      if (u.pathname === '/mcp') {
        return makeTrackedResponse('', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
      }
      if (u.host === 'app0.example.com') {
        return makeTrackedResponse('not html', { status: 302, headers: { location: '/login' } });
      }
      return makeTrackedResponse(`<title>Title ${u.host}</title>`, {
        status: 200,
        headers: { 'content-type': 'Text/HTML; charset=utf-8' },
      });
    } finally {
      inFlight--;
    }
  };

  const res = await handle(env, fetchFn, 'b');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(peakInFlight <= MAX_CONCURRENT_PROBES, `expected <= ${MAX_CONCURRENT_PROBES} concurrent probes, saw ${peakInFlight}`);
  assert.equal(uncancelledBodies, 0, 'every probed response body must be read or cancelled');
  assert.match(html, /Title app1\.example\.com/);
});

test('handleHealthCheck caps concurrent outbound probes to 6 so hanging hosts do not starve healthy hosts', async () => {
  const hanging = Array.from({ length: 7 }, (_, i) => ({ host: `hang${i}.example.com`, dashboard: true, mcp: true }));
  const healthy = { host: 'ok.example.com', dashboard: true, mcp: true };
  let inFlight = 0;
  let peakInFlight = 0;

  const fetchFn = async (url, init) => {
    const u = new URL(url);
    inFlight++;
    peakInFlight = Math.max(peakInFlight, inFlight);
    try {
      if (u.host === 'ok.example.com') {
        await new Promise((r) => setTimeout(r, 10));
        return u.pathname === '/mcp'
          ? new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer' } })
          : new Response('ok', { status: 200 });
      }
      await new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), {
          once: true,
        });
      });
    } finally {
      inFlight--;
    }
  };

  const origTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => origTimeout.call(AbortSignal, 60);
  try {
    const req = new Request('https://index.example.com/api/health', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ targets: [...hanging, healthy] }),
    });
    const res = await handleHealthCheck(req, env, fetchFn);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(peakInFlight <= MAX_CONCURRENT_PROBES, `expected <= ${MAX_CONCURRENT_PROBES} concurrent probes, saw ${peakInFlight}`);
    assert.equal(data.results['ok.example.com'].dashboard.status, 'up');
    assert.equal(data.results['ok.example.com'].mcp.status, 'up');
    assert.equal(data.results['hang0.example.com'].dashboard.status, 'down');
  } finally {
    AbortSignal.timeout = origTimeout;
  }
});
