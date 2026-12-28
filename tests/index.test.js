import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostsFromDns, mcpHostsFromAccess, namesFromAccess, tidyName, titleFromHtml } from '../src/discover.js';
import { handle } from '../src/handle.js';
import { CUSTOM_NAMES_KEY, handleNameUpdate } from '../src/names.js';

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
