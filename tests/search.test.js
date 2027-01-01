import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADAPTERS, EXTERNAL_SOURCES, TYPES, isReadTool, pickAdapter } from '../src/search/adapters.js';
import { limitFetch, listSources, searchAll, tokenName } from '../src/search/engine.js';
import { formatSearch } from '../src/search/format.js';
import { payloadOf, rank, readPath, rowsOf, snippet, toDate, toRecord } from '../src/search/normalize.js';
import { buildPlan, isIdentifier, queriesFor } from '../src/search/query.js';
import { handleSearch, handleSources, renderSearch } from '../src/search/web.js';
import { SERVERS, createWorld } from './support/world.js';

const search = async (options, args, limits) => {
  const world = createWorld(options);
  const result = await searchAll(world, buildPlan(args), limits);
  await world.settle();
  const by = Object.fromEntries(result.sources.map((s) => [s.sub, s]));
  return { world, result, by, text: formatSearch(result) };
};
const call = (adapter, tool) => ADAPTERS.find((a) => a.id === adapter).calls.find((c) => c.tool === tool);

test('filters are read from the query, and parameters win over them', () => {
  const typed = buildPlan({ query: 'brakes source:Car,Bank after:2026 before:2026-07 type:service' });
  assert.deepEqual([typed.text, typed.sources, typed.types, typed.after, typed.before], ['brakes', ['car', 'bank'], ['service'], '2026-01-01', '2026-07-01']);
  const both = buildPlan({ query: 'brakes source:car after:2020', sources: ['bank'], after: '2026-02-03', types: ['task'] });
  assert.deepEqual([both.sources, both.types, both.after], [['bank'], ['task'], '2026-02-03']);
  assert.match(buildPlan({ query: 'x1 after:soon' }).errors[0], /not a date/);
  assert.match(buildPlan({ query: 'x1', before: '2026-02-30' }).errors[0], /not a date/);
});

test('identifiers are told apart from years, dates and short codes', () => {
  for (const yes of ['4821', 'SN-88X1204', '112-4455667', 'be600m1']) assert.ok(isIdentifier(yes), yes);
  for (const no of ['2026', '2026-01', '5w-30', 'r134', 'brakes', '42']) assert.ok(!isIdentifier(no), no);
});

test('a source that matches one substring gets identifiers and specific words, not "cost" or "service"', () => {
  assert.deepEqual(queriesFor(buildPlan({ query: 'equinox service cost warranty' })), ['equinox', 'warranty']);
  assert.deepEqual(queriesFor(buildPlan({ query: 'order 112-4455667' })), ['112-4455667']);
  assert.deepEqual(queriesFor(buildPlan({ query: 'total cost' })), ['total', 'cost']);
});

test('answers are unwrapped from every shape the servers use', () => {
  const rows = [{ id: 1 }];
  assert.deepEqual(payloadOf({ content: [{ type: 'text', text: JSON.stringify(rows) }] }), rows);
  assert.deepEqual(payloadOf({ structuredContent: { result: JSON.stringify(rows) } }), rows);
  assert.deepEqual(payloadOf({ content: [{ type: 'text', text: `note\n<untrusted_email_content>\n${JSON.stringify(rows)}\n</untrusted_email_content>` }] }), rows);
  assert.deepEqual(payloadOf({ content: [{ type: 'text', text: '{"id":1}' }, { type: 'text', text: '{"id":2}' }] }), [{ id: 1 }, { id: 2 }]);
  assert.throws(() => payloadOf({ isError: true, content: [{ type: 'text', text: 'Error executing tool' }] }), /its tool failed: Error executing tool/);
});

test('an answer that cannot be read is an error, never "no results"', () => {
  assert.throws(() => rowsOf('Something unexpected happened', { items: 'items' }), /cannot read/);
  assert.throws(() => rowsOf({ other: 1 }, { items: 'items' }), /cannot read/);
  assert.deepEqual(rowsOf('No messages found', { items: '*' }), []);
  assert.deepEqual(rowsOf({ page: { hits: [{ id: 1 }] } }, { items: '*' }), [{ id: 1 }]);
});

test('records are normalized: dates, money, labels, lists and links', () => {
  assert.equal(toDate('2026-12-30 14:48'), '2026-12-30');
  assert.equal(toDate('2027-01-01T03:00:00Z'), '2026-12-31', 'local day in Chicago');
  assert.equal(toDate('Thu, 31 Dec 2026 12:00:00 -0600'), '2026-12-31');
  assert.equal(toDate('whenever'), null);
  assert.equal(readPath({ a: [{ b: 'x' }, { b: 'y' }] }, null, 'Kinds: a[].b'), 'Kinds: x, y');
  assert.equal(readPath({ a: { b: 1 }, c: 'z' }, null, 'a|c'), 'z');

  const bank = toRecord({ id: 't9', date: '2026-01-02', amount: -783.09, merchant: 'Garage' }, [], call('transactions', 'search_transactions'));
  assert.deepEqual([bank.amount, bank.link], ['-$783.09', 'https://app.monarch.com/transactions/t9']);
  const home = toRecord({ id: 'h1', asset_id: 'water heater', task: 'Flush', service_date: '2026-01-02', cost_cents: 12050 }, {}, call('home-assets', 'list_service_history'));
  assert.deepEqual([home.amount, home.link, home.date], ['$120.50', '/assets/water%20heater', '2026-01-02']);
});

test('ranking: more words beat fewer, and exact identifiers are marked only as whole tokens', () => {
  const plan = buildPlan({ query: 'equinox brakes 4821' });
  const record = (title, text = '') => ({ id: '', title, context: '', text, date: null });
  assert.ok(rank(record('Equinox brakes'), plan).score > rank(record('Equinox'), plan).score);
  assert.equal(rank(record('Card', 'Rewards (...4821)'), plan).exact, true);
  assert.equal(rank(record('Card', 'ref 94821'), plan).exact, false);
  const long = `${'padding '.repeat(40)}the equinox needs brakes ${'tail '.repeat(40)}`;
  assert.match(snippet(long, plan.terms, 120), /^…(.*)equinox needs brakes(.*)…$/);
  assert.ok(snippet(long, plan.terms, 120).length <= 122);
});

test('every adapter is valid, read-only and uses known types', () => {
  for (const a of ADAPTERS) {
    for (const c of a.calls) {
      assert.ok(isReadTool({ name: c.tool }), c.tool);
      assert.ok(TYPES.includes(c.type), c.type);
      assert.ok(c.map.title && c.map.id && (c.mode === 'local' || c.query), `${a.id} ${c.tool}`);
    }
  }
  assert.ok(EXTERNAL_SOURCES.every((s) => s.url.startsWith('https://')));
});

test('the read-only gate refuses write tools, whatever they are called with', () => {
  for (const name of ['delete_transaction', 'pause_device', 'log_food', 'apply_correction', 'getaway', 'update-tasks']) assert.equal(isReadTool({ name }), false, name);
  assert.equal(isReadTool({ name: 'search_things', annotations: { readOnlyHint: false } }), false);
  for (const name of ['search', 'find-tasks', 'GetMerchants', 'list_items']) assert.equal(isReadTool({ name }), true, name);
});

test('adapters are picked by tools; an unknown server with a text query works, one without is a gap', () => {
  assert.equal(pickAdapter(SERVERS.receipts.tools).id, 'purchases');
  assert.equal(pickAdapter(SERVERS.garage.tools).id, 'vehicles');
  const auto = pickAdapter(SERVERS.lan.tools);
  assert.deepEqual([auto.id, auto.calls.map((c) => c.tool), auto.calls[0].query], ['generic', ['list_devices'], 'search']);
  assert.equal(pickAdapter(SERVERS.runner.tools), null);
  const needsMore = [{ name: 'search_x', inputSchema: { properties: { query: { type: 'string' }, account: { type: 'string' } }, required: ['query', 'account'] } }];
  assert.equal(pickAdapter(needsMore), null);
});

test('one search reaches every discovered source and groups the results', async () => {
  const { by, text, world } = await search({}, { query: 'equinox service cost warranty' });
  assert.deepEqual(Object.keys(by).sort(), [...Object.keys(SERVERS), 'todoist'].sort());
  assert.equal(by.garage.results[0].title, 'Front brake pads');
  assert.equal(by.garage.results[0].amount, '$412.50');
  assert.ok(by.garage.results.every((r) => r.context.includes('Equinox')), 'the other vehicle does not match');
  assert.deepEqual(by.bank.results.map((r) => r.id).sort(), ['t1', 't3']);
  assert.equal(by.receipts.results[0].title, 'Cordless vacuum');
  assert.equal(by.files.results[0].id, 'Lists/equinox manual notes.docx');
  assert.match(text, /## garage \(Garage app; link https:\/\/garage\.example\.com\/\)/);
  assert.match(text, /2026-11-19 \| service \| Front brake pads \| \$412\.50 \| .*id=equinox:1/);
  assert.match(text, /\+ 6 more in garage/);
  assert.match(text, /No search tool: runner/);
  assert.match(text, /Not connected \(no token\): todoist/);
  assert.ok(text.length < 4000, `compact: ${text.length} characters`);
  assert.ok(world.calls.every(([, name]) => isReadTool({ name })));
});

test('a new MCP subdomain with a search tool joins without a code change', async () => {
  const notes = { tools: [{ name: 'search_notes', inputSchema: { properties: { query: { type: 'string' } } } }], call: () => ({ content: [{ type: 'text', text: '[{"id":"n1","title":"Equinox key code","created_at":"2026-01-05"}]' }] }) };
  const { by } = await search({ servers: { ...SERVERS, notes } }, { query: 'equinox' });
  assert.deepEqual(by.notes.results.map((r) => [r.id, r.title, r.date, r.link]), [['n1', 'Equinox key code', '2026-01-05', 'https://notes.example.com/']]);
});

test('an automatic source can give its own https link per record, and nothing else', async () => {
  const jobs = { tools: [{ name: 'search_items', inputSchema: { properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } }], call: () => ({ content: [{ type: 'text', text: JSON.stringify({ count: 2, results: [{ id: 'a#1', title: 'Equinox one', status: 'completed', url: 'https://code.example.org/1' }, { id: 'a#2', title: 'Equinox two', url: 'javascript:alert(1)' }] }) }] }) };
  const { by } = await search({ servers: { jobs } }, { query: 'equinox' });
  assert.deepEqual(by.jobs.results.map((r) => r.link).sort(), ['https://code.example.org/1', 'https://jobs.example.com/']);
});

test('failed sources are named with a reason while the others still answer', async () => {
  const { by, text } = await search({ down: { bank: 'http', files: 'hang', receipts: 'auth', kitchen: 'tool' } }, { query: 'equinox' }, { timeoutMs: 60 });
  assert.equal(by.garage.status, 'ok');
  assert.ok(by.garage.results.length);
  assert.deepEqual([by.bank.status, by.files.status, by.receipts.status, by.kitchen.status], ['unreachable', 'unreachable', 'unauthorized', 'error']);
  const line = text.split('\n').find((l) => l.startsWith('NOT SEARCHED, results are incomplete'));
  assert.match(line, /bank: unreachable \(HTTP 530\)/);
  assert.match(line, /files: unreachable \(timed out after 0\.06s \(health check: down\)\)/);
  assert.match(line, /receipts: unauthorized/);
  assert.match(line, /kitchen: error \(its tool failed: Error executing tool\)/);
});

test('a source where only some calls fail is marked partial', async () => {
  const garage = { ...SERVERS.garage, call: (name, args) => (name === 'list_watch_items' ? { isError: true, content: [] } : SERVERS.garage.call(name, args)) };
  const { by, text } = await search({ servers: { garage } }, { query: 'equinox' });
  assert.equal(by.garage.status, 'partial');
  assert.ok(by.garage.results.length);
  assert.match(text, /## garage \(.*PARTIAL: its tool failed/);
});

test('filters: source, type and dates', async () => {
  const one = await search({}, { query: 'equinox', sources: ['garage', 'nowhere'] });
  assert.deepEqual(one.result.sources.map((s) => s.sub), ['garage']);
  assert.match(one.text, /Unknown source: nowhere\. Sources: .*bank/);

  const typed = await search({}, { query: 'equinox', types: ['service'] });
  assert.ok(typed.by.garage.results.every((r) => r.type === 'service'));
  assert.equal(typed.by.bank.status, 'filtered');
  assert.ok(!typed.world.calls.some(([sub, name]) => sub === 'bank' || name === 'list_watch_items'));

  const dated = await search({}, { query: 'equinox', after: '2026-06', before: '2026-11-20' });
  assert.deepEqual(dated.by.garage.results.map((r) => r.date), ['2026-11-19']);
  assert.equal(dated.by.garage.undated, 1);
  assert.match(dated.text, /1 undated left out/);
  assert.deepEqual(dated.by.bank.results, [], 'before is exclusive even if the source treats it as inclusive');
  assert.equal(dated.world.calls.find(([sub]) => sub === 'bank')[2].start_date, '2026-06-01');
});

test('identifiers are pinned, including ones a source matches but does not return', async () => {
  const card = await search({}, { query: 'card 4821' });
  assert.match(card.text, /## Exact identifier matches\n\[bank\] 2026-11-20 \| transaction \| Corner Garage/);
  const serial = await search({}, { query: 'SN-88X1204' });
  assert.equal(serial.by.receipts.results[0].exact, true);
  assert.match(serial.text, /## Exact identifier matches\n\[receipts\] .*Cordless vacuum/);
});

test('only the owner\'s own foods are returned, and only when they match', async () => {
  assert.deepEqual((await search({}, { query: 'oat' })).by.kitchen.results.map((r) => r.title), ['Oat Bar (Acme)']);
  assert.deepEqual((await search({}, { query: 'equinox' })).by.kitchen.results, []);
});

test('tokens go only to their own source, and nothing found is stored', async () => {
  const world = createWorld();
  const sent = [];
  const spy = { ...world, fetchFn: (url, init) => (sent.push([new URL(url).host, new Headers(init?.headers).get('authorization')]), world.fetchFn(url, init)) };
  await searchAll(spy, buildPlan({ query: 'equinox' }));
  await world.settle();
  for (const [host, auth] of sent) {
    if (auth?.startsWith('Bearer secret-')) assert.equal(host, `${auth.slice('Bearer secret-'.length)}.example.com`);
  }
  assert.deepEqual([...world.store.keys()].sort(), ['search:hosts', 'search:tools']);
  assert.doesNotMatch([...world.store.values()].join(), /Corner|brake|secret-/);
});

test('a warm search skips discovery and tool listing, and fits the free request limit', async () => {
  const world = createWorld();
  await searchAll(world, buildPlan({ query: 'equinox' }));
  await world.settle();
  world.requests.length = 0;
  await searchAll(world, buildPlan({ query: 'equinox warranty' }));
  assert.ok(!world.requests.some((r) => r.startsWith('api.cloudflare.com')));
  assert.ok(world.requests.length <= 20, String(world.requests.length));
});

test('a source over the request budget is reported, and at most 6 requests run at once', async () => {
  const limited = limitFetch(async () => new Response('ok'), 1);
  await limited('https://a.example.com');
  await assert.rejects(limited('https://b.example.com'), /request limit/);
  let active = 0;
  let most = 0;
  const slow = limitFetch(async () => {
    most = Math.max(most, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
  });
  await Promise.all(Array.from({ length: 20 }, () => slow('https://a.example.com')));
  assert.equal(most, 6);
});

test('the registry lists adapter, health, latency and gaps for every source', async () => {
  const world = createWorld({ noToken: ['files'], down: { bank: 'http' } });
  const rows = Object.fromEntries((await listSources(world, { refresh: true })).map((r) => [r.sub, r]));
  assert.deepEqual([rows.garage.status, rows.garage.health, rows.garage.adapter], ['ok', 'up', 'vehicles']);
  assert.equal(typeof rows.garage.ms, 'number');
  assert.deepEqual([rows.bank.status, rows.bank.health], ['unreachable', 'down']);
  assert.deepEqual([rows.files.status, rows.files.health, rows.files.secret], ['no_token', 'up', 'MCP_TOKEN_FILES']);
  assert.equal(rows.runner.status, 'no_search_tool');
  assert.equal(tokenName('my-app'), 'MCP_TOKEN_MY_APP');
});

test('the debug page and its endpoints are closed without a confirmed Access sign-in', async () => {
  const world = createWorld();
  const post = (headers, url = 'https://index.example.com/api/search') => new Request(url, { method: 'POST', headers, body: '{"query":"equinox"}' });
  assert.equal((await handleSearch(post({}), world)).status, 403);
  assert.equal((await handleSearch(post({ 'x-requested-with': 'fetch' }), world)).status, 403);
  assert.equal((await handleSources(post({ 'x-requested-with': 'fetch', 'cf-access-jwt-assertion': 'a.b.c' }), world)).status, 403);
  world.env.SEARCH_DEV = '1';
  assert.equal((await handleSearch(post({ 'x-requested-with': 'fetch' }), world)).status, 403, 'the development switch does nothing on a real host');
  const local = await handleSearch(post({ 'x-requested-with': 'fetch' }, 'http://localhost:8788/api/search'), world);
  assert.equal(local.status, 200);
  assert.ok((await local.json()).sources.some((s) => s.sub === 'garage' && s.results.length));
  assert.match(await renderSearch('abc1234').text(), /Build abc1234/);
});
