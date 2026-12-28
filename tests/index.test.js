import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostsFromDns, namesFromAccess, tidyName, titleFromHtml } from '../src/discover.js';
import { handle } from '../src/handle.js';

const env = { CF_API_TOKEN: 't0ken', CF_ACCOUNT_ID: 'acct', CF_ZONE_ID: 'zone', SITE_HOST: 'index.example.com' };
const rec = (name, extra) => ({ type: 'CNAME', name, proxied: true, ...extra });
const json = (result, total_pages = 1) => Response.json({ success: true, result, result_info: { total_pages } });

function fakeFetch({ dns = [[]], access = [[]], pages = {} }) {
  return async (url, init) => {
    const u = new URL(url);
    if (u.host === 'api.cloudflare.com') {
      assert.equal(init.headers.Authorization, 'Bearer t0ken');
      const set = u.pathname.endsWith('/dns_records') ? dns : access;
      if (set === 'fail') return new Response('no', { status: 403 });
      return json(set[Number(u.searchParams.get('page')) - 1], set.length);
    }
    assert.equal(init.headers, undefined, 'the token must never go to a listed site');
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

test('MCP-only apps get their own section and address, not a link', async () => {
  const fetchFn = fakeFetch({ dns: [[rec('one.example.com'), rec('two.example.com')]] });
  const html = await (await handle({ ...env, MCP_ONLY: ' Two , ' }, fetchFn, 'b')).text();
  const [dashboards, mcp] = html.split('<h2>MCP only</h2>');
  assert.match(dashboards, /<h2>Dashboards<\/h2>.*href="https:\/\/one\.example\.com\/"/s);
  assert.doesNotMatch(dashboards, /two\.example/);
  assert.match(mcp, />two\.example\.com\/mcp</);
  assert.doesNotMatch(mcp, /href=/);
});

test('with no MCP-only setting everything is a dashboard', async () => {
  const html = await (await handle(env, fakeFetch({ dns: [[rec('one.example.com')]] }), 'b')).text();
  assert.doesNotMatch(html, /MCP only/);
});
