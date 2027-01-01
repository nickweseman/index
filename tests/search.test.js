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
      assert.ok([c.type, ...(c.types ?? [])].every((t) => TYPES.includes(t)), c.tool);
      assert.ok(c.map.title && c.map.id && (c.mode === 'local' || c.query), `${a.id} ${c.tool}`);
    }
  }
  assert.ok(EXTERNAL_SOURCES.every((s) => s.url.startsWith('https://')));
});

test('the read-only gate refuses write tools, whatever they are called with', () => {
  for (const name of ['delete_transaction', 'pause_device', 'log_food', 'apply_correction', 'getaway', 'update-tasks']) assert.equal(isReadTool({ name }), false, name);
  assert.equal(isReadTool({ name: 'search_things', annotations: { readOnlyHint: false } }), false);
  assert.equal(isReadTool({ name: 'findings_clear' }), false);
  for (const name of ['search', 'find-tasks', 'GetMerchants', 'list_items', 'findings']) assert.equal(isReadTool({ name }), true, name);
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

/** One fake server: answers maps a tool name to its payload, or to a function of the arguments. */
const fake = (answers, queryKey = {}, extra = {}) => ({
  ...extra,
  answers,
  tools: Object.keys(answers).map((name) => ({ name, inputSchema: { properties: queryKey[name] ? { [queryKey[name]]: { type: 'string' }, limit: { type: 'integer' } } : {}, required: [] } })),
  call: (name, args) => {
    const value = typeof answers[name] === 'function' ? answers[name](args) : answers[name];
    return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] };
  },
});
const WIDE = {
  money: fake({
    search_transactions: [],
    get_accounts: [{ id: 'a1', name: 'Zephyr Checking', type: 'depository', balance: 120.5, institution: 'Sample Bank', sync: { state: 'ok' } }],
    get_recurring_transactions: [{ date: '2027-01-09', amount: -12, stream: { id: 's1', name: 'Zephyr Music', frequency: 'monthly' }, category: 'Fun', account: 'Card' }],
    get_transaction_rules: [{ id: 'r1', merchant_criteria: [{ operator: 'contains', value: 'zephyr' }], set_category_action: { id: 'c', name: 'Travel' }, set_merchant_action: null, add_tags_action: null }],
    get_budgets: [{ id: 'b1', name: 'Zephyr fund', planned: 50, actual: 20, remaining: 30, category_group: 'Fun', month: '2027-01-01' }],
    get_goals: { count: 1, goals: [{ id: 'g1', name: 'Zephyr trip', target_amount: 900, status: 'active' }] },
  }, { search_transactions: 'search' }, { session: true }),
  mail: fake({ search_messages: { messages: [] } }, { search_messages: 'query' }),
  todo: fake({ 'find-tasks': { tasks: [] }, 'find-projects': {} }),
  cars: fake({ list_vehicles: { vehicles: [{ id: 'one' }, { id: 'two' }] }, list_service_history: { entries: [] }, list_watch_items: { items: [] }, list_maintenance_rules: { rules: [] } }),
  house: fake({ list_assets: [], list_service_history: { entries: [] }, list_watch_items: [], list_maintenance_rules: [] }),
  receipts: fake({
    list_items: { items: [] }, get_claim_packet: '',
    get_action_queue: { openClaims: [{ itemId: 'i1', itemName: 'Zephyr fan', activeClaim: { openedDate: '2026-12-01', rmaNumber: 'R-77', notes: 'sent back' } }], awaitingRefund: [{ itemId: 'i2', itemName: 'Zephyr lamp', merchantName: 'Shop', refundExpectedUsd: 20, openedDate: '2026-12-02', daysWaiting: 30 }] },
  }),
  bills: fake({ search: [], list_series: [], findings: [{ id: 'f1', type: 'price_increase', title: 'Zephyr Music went up', summary: 'From $10 to $12', suggested_action: 'Review', status: 'open', created_at: '2026-12-20T10:00:00Z' }] }),
  gymlog: fake({ list_exercises: { exercises: [] }, list_sessions: { sessions: [] }, list_gyms: { gyms: [{ id: 'y1', name: 'North', notes: '', equipment: [{ id: 'q', name: 'Zephyr rower', notes: 'row 3' }] }] } }),
  eats: fake({ search_foods: 'Held here:\n\nFrom', list_saved_meals: 'Zephyr bowl — id 0a1b2c3d-0000-4000-8000-000000000002: 400 kcal\n  Oats 50g\n  Milk 100g\n\nToast — id 0a1b2c3d-0000-4000-8000-000000000003: 200 kcal\n  Bread 60g' }),
  papers: fake({ find_documents: (a) => (a.search_inside && a.query === 'zephyr' ? { match: 'all words', documents: [{ path: 'notes.docx', modified: '2026-01-01 10:00', stored: 'on this computer' }] } : { match: 'some words only', documents: [{ path: 'noise.docx', modified: '2026-01-01 10:00' }] }) }),
  shop: fake({ list_items: { items: [] }, get_cart_plan: { run_id: 1, lines: [{ item_id: 4, option_id: 9, name: 'Zephyr tea', store: 'north', label: '20 ct', qty: 2, line_subtotal: 8.5 }], subtotals: {} } }),
  net: fake({
    list_devices: { devices: [{ id: 1, name: 'Zephyr tablet', vendor: 'Acme', last_ip: '192.0.2.4', groups: ['Kids'], last_seen: '2027-01-01T03:00:00Z' }] },
    list_groups: { groups: [{ id: 2, name: 'Kids', members: [{ id: 1, name: 'Zephyr tablet' }] }] },
    list_schedules: { schedules: [{ id: 3, name: 'Bedtime', target_name: 'Zephyr tablet', days: 'Mon', start_local: '21:00', end_local: '06:00' }] },
    get_audit_log: { entries: [{ id: 4, ts: '2026-12-31T20:00:00Z', actor: 'web', action: 'pause', detail: 'Zephyr tablet' }] },
  }),
  jobs: fake({ search_items: { results: [] } }, { search_items: 'query' }),
  copies: fake({ search_backups: { results: [] } }, { search_backups: 'query' }),
  games: fake({ search_games: { results: [] } }, { search_games: 'query' }),
  quiz: fake({ list_questions: { questions: [] } }, { list_questions: 'query' }),
};

/** Searches with the tool lists already saved, as after "Check all now". */
const wideSearch = async (args, servers = WIDE) => {
  const world = createWorld({ servers });
  await listSources(world, { refresh: true });
  await world.settle();
  world.requests.length = 0;
  const result = await searchAll(world, buildPlan(args));
  const sources = result.sources.filter((s) => s.status !== 'no_token');
  return { world, sources, by: Object.fromEntries(sources.map((s) => [s.sub, s])), text: formatSearch(result) };
};

test('the added record types are read from the answers the real tools give', async () => {
  const { by, text } = await wideSearch({ query: 'zephyr' });
  const of = (sub) => by[sub].results.map((r) => `${r.type}|${r.title}|${r.amount ?? ''}`).sort();
  for (const s of Object.values(by)) assert.equal(s.status, 'ok', `${s.sub}: ${s.reason}`);
  assert.deepEqual(of('money'), ['account|Zephyr Checking|$120.50', 'recurring|Zephyr Music|-$12.00', 'rule|zephyr|'], 'budgets and goals wait to be asked for');
  assert.deepEqual(of('receipts'), ['claim|Zephyr fan|', 'claim|Zephyr lamp|$20.00']);
  assert.match(by.receipts.results.find((r) => r.id === 'i1').text, /RMA: R-77 · sent back/);
  assert.deepEqual(of('bills'), ['finding|Zephyr Music went up|']);
  assert.deepEqual(of('gymlog'), ['gym|North|']);
  assert.deepEqual(of('eats'), ['meal|Zephyr bowl|']);
  assert.match(by.eats.results[0].text, /Oats 50g Milk 100g/);
  assert.deepEqual(of('shop'), ['cart|Zephyr tea|$8.50']);
  assert.deepEqual(of('net'), ['activity|pause|', 'device|Zephyr tablet|', 'group|Kids|', 'schedule|Bedtime|']);
  assert.match(text, /notes\.docx/);

  const asked = await wideSearch({ query: 'zephyr budget goal' });
  assert.ok(['budget', 'goal'].every((t) => asked.by.money.results.some((r) => r.type === t)));
  const byType = await wideSearch({ query: 'zephyr', types: ['budget'] });
  assert.deepEqual(byType.by.money.results.map((r) => r.type), ['budget']);
});

// The same servers once they offer their own search over everything
const found = (...results) => ({ query: '', count: results.length, results });
const OWN = {
  ...WIDE,
  money: fake({ ...WIDE.money.answers, search_monarch: (a) => ({ ...found(
    { id: 't9', type: 'transaction', title: 'Zephyr Air', date: '2026-12-01', amount: -80, text: 'Travel' },
    { id: 't8', type: 'transaction', title: 'Hidden match', date: '2026-11-01', amount: -1, text: '' },
    { id: 'a1', type: 'account', title: 'Zephyr Checking', date: null, status: 'needs_reauth', amount: 120.5, text: 'Sample Bank' },
    { id: 'a2', type: 'account', title: 'Other', date: null, text: '' },
    { id: 'h1', type: 'holding', title: 'Zephyr Fund', amount: 300, text: 'ZPH' },
    { id: 'x', type: 'surprise', title: 'Zephyr odd', text: a.query },
  ), not_searched: ['rules'] }) }, { search_monarch: 'query' }, { session: true }),
  cars: fake({ ...WIDE.cars.answers, search_vehicles: found({ id: 'f1', type: 'fuel', title: 'Fuel fill-up, 9 gallons', date: '2019-05-01', text: 'Sedan · zephyr road' }) }, { search_vehicles: 'query' }),
  gymlog: fake({ ...WIDE.gymlog.answers, search_workouts: found({ id: 'w1', type: 'workout', title: 'Back', date: '2019-01-01', text: 'zephyr rower' }) }, { search_workouts: 'query' }),
  net: fake({ ...WIDE.net.answers, search_network: found({ id: 1, type: 'device', title: 'Zephyr tablet', status: 'blocked', text: '' }) }, { search_network: 'query' }),
  eats: fake({ ...WIDE.eats.answers, search_food_log: { ...found({ id: 'e1', type: 'entry', title: 'Zephyr bowl', date: '2026-12-31', text: 'Lunch' }), note: 'earlier days are off' } }, { search_food_log: 'query' }),
  shop: fake({ ...WIDE.shop.answers, search_prices: found({ id: 5, type: 'price', title: 'Zephyr tea', date: '2026-10-01', amount: 4, text: 'North' }) }, { search_prices: 'query' }),
};
const toolsCalled = (world, sub) => world.calls.filter((c) => c[0] === sub).map((c) => c[1]);

test("a server's own wide search replaces the calls it covers, and only those", async () => {
  const { world, by } = await wideSearch({ query: 'zephyrs' }, OWN);
  const of = (sub) => by[sub].results.map((r) => `${r.type}|${r.title}|${r.amount ?? ''}`).sort();
  assert.deepEqual(toolsCalled(world, 'money'), ['search_monarch']);
  assert.deepEqual(toolsCalled(world, 'cars'), ['search_vehicles'], 'no request per vehicle');
  assert.deepEqual(toolsCalled(world, 'gymlog'), ['search_workouts']);
  assert.deepEqual(toolsCalled(world, 'net'), ['search_network']);
  assert.deepEqual(toolsCalled(world, 'eats').sort(), ['list_saved_meals', 'search_food_log', 'search_foods']);
  assert.deepEqual(of('money'), ['account|Zephyr Checking|$120.50', 'holding|Zephyr Fund|$300.00', 'transaction|Hidden match|-$1.00', 'transaction|Zephyr Air|-$80.00', 'transaction|Zephyr odd|']);
  assert.match(by.money.results.find((r) => r.id === 't9').link, /transactions\/t9$/);
  assert.match(by.money.results.find((r) => r.id === 'a1').link, /accounts\/details\/a1$/);
  assert.deepEqual(of('cars'), ['fuel|Fuel fill-up, 9 gallons|']);
  assert.deepEqual(of('eats'), ['eaten|Zephyr bowl|', 'meal|Zephyr bowl|']);
  assert.ok(of('shop').includes('price|Zephyr tea|$4.00'));
  assert.deepEqual([by.money.status, by.money.reason], ['partial', 'not searched: rules']);
  assert.match(by.eats.reason, /earlier days are off/);
  const odd = by.money.results.find((r) => r.id === 'x');
  assert.match(odd.text, /^zephyr$/, 'the stem is sent, because the source matches part of a word');
});

test('a wide search still obeys type filters, and budgets still have their own call', async () => {
  const fuel = await wideSearch({ query: 'zephyr', types: ['fuel'] }, OWN);
  assert.deepEqual(fuel.sources.filter((s) => s.results.length).map((s) => s.sub), ['cars']);
  const account = await wideSearch({ query: 'zephyr', types: ['account'] }, OWN);
  assert.deepEqual(account.by.money.results.map((r) => r.id), ['a1']);
  const budget = await wideSearch({ query: 'zephyr', types: ['budget'] }, OWN);
  assert.deepEqual(toolsCalled(budget.world, 'money'), ['get_budgets']);
});

test('without words to search for, the listing tools are used', async () => {
  const { world } = await wideSearch({ query: 'after:2026-01-01', sources: ['cars'] }, OWN);
  assert.ok(toolsCalled(world, 'cars').includes('list_service_history'));
  assert.ok(!toolsCalled(world, 'cars').includes('search_vehicles'));
});

test('text inside files counts only when a file has every word', async () => {
  const inside = await search({}, { query: 'lantern tarp', sources: ['files'] });
  assert.deepEqual(inside.by.files.results.map((r) => r.title), ['Lists/camping.docx']);
  assert.match(inside.by.files.results[0].text, /all words found in the file/);
  const some = await search({}, { query: 'lantern zzz', sources: ['files'] });
  assert.deepEqual(some.by.files.results, []);
});

test('the widest search of 16 sources stays under the free request limit, with nothing skipped', async () => {
  const { world, sources } = await wideSearch({ query: 'zephyr lantern tarpaulin budget goal' });
  assert.equal(sources.length, 16);
  assert.ok(sources.every((s) => s.status === 'ok'), JSON.stringify(sources.map((s) => [s.sub, s.status, s.reason])));
  assert.ok(world.requests.length <= 46, String(world.requests.length));
  const own = await wideSearch({ query: 'zephyr lantern tarpaulin budget goal' }, OWN);
  assert.ok(own.world.requests.length <= 36, `with the wide tools: ${own.world.requests.length}`);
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
