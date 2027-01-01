// Invented apps on example.com behind a fake fetch: Cloudflare's API plus one small MCP server per app.
import { DatabaseSync } from 'node:sqlite';
import { tokenName } from '../../src/search/engine.js';

const str = (...keys) => ({ type: 'object', properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])) });
const tool = (name, inputSchema = str(), extra = {}) => ({ name, inputSchema, ...extra });
const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
const has = (row, q) => JSON.stringify(row).toLowerCase().includes(String(q).toLowerCase());

const CHARGES = [
  { id: 't1', date: '2026-11-20', amount: -412.5, merchant: 'Corner Garage', category: 'Auto Maintenance', account: 'Rewards Card (...4821)', notes: 'Equinox brakes', tags: [] },
  { id: 't2', date: '2026-10-02', amount: -18.25, merchant: 'Book Nook', category: 'Shopping', account: 'Checking (...7730)', notes: null, tags: [] },
  { id: 't3', date: '2025-03-04', amount: -99, merchant: 'Warranty Plus', category: 'Insurance', account: 'Rewards Card (...4821)', notes: null, tags: [{ name: 'car' }] },
];
const VEHICLES = [{ id: 'sedan', name: '2001 Sample Sedan' }, { id: 'equinox', name: '2016 Chevrolet Equinox' }];
const SERVICES = {
  sedan: [{ id: 'sedan:1', serviceDate: '2026-05-01', task: 'Oil change', costDollars: 40, shop: 'Quick Lube', comments: null }],
  equinox: [
    { id: 'equinox:1', serviceDate: '2026-11-19', task: 'Front brake pads', costDollars: 412.5, shop: 'Corner Garage', comments: '24 month warranty on parts' },
    ...Array.from({ length: 9 }, (_, i) => ({ id: `equinox:${i + 2}`, serviceDate: `2025-0${i + 1}-10`, task: `Oil change ${i + 1}`, costDollars: 45, shop: 'Quick Lube', comments: null })),
  ],
};
const ITEMS = [{ id: 'w1', name: 'Cordless vacuum', brand: 'Acme', model: 'V9', merchantName: 'Big Store', purchaseDate: '2026-02-01', totalUsd: 199.99, status: 'active', coverageLayers: [{ label: 'Manufacturer warranty', endDate: '2031-02-01' }] }];
const SERIALS = { w1: 'SN-88X1204' };

const FILES = [
  { path: 'Lists/equinox manual notes.docx', modified: '2026-06-01 09:30', stored: 'cloud', inside: '' },
  { path: 'Lists/camping.docx', modified: '2026-05-01 09:30', stored: 'on this computer', inside: 'lantern and tarp' },
];
/** Like the real one: files with every word, or else files with some of them. */
function findFiles({ query, search_inside: inside }) {
  const words = query.split(' ');
  const hits = (f) => words.filter((w) => f.path.includes(w) || (inside && f.inside.includes(w))).length;
  const full = FILES.filter((f) => hits(f) === words.length);
  const found = full.length ? full : FILES.filter(hits);
  return { match: full.length ? 'all words' : found.length ? 'some words only' : 'none', documents: found.map(({ inside: _, ...f }) => f) };
}

/** sub -> { tools, call(name, args), session?, sse? } */
export const SERVERS = {
  bank: {
    session: true,
    tools: [tool('search_transactions', str('search', 'start_date', 'end_date')), tool('get_transaction_details'), tool('delete_transaction')],
    call: (_, a) => ({ content: [], structuredContent: { result: JSON.stringify(CHARGES.filter((c) => has(c, a.search))) } }),
  },
  garage: {
    tools: [tool('list_vehicles'), tool('list_service_history'), tool('list_watch_items'), tool('list_maintenance_rules'), tool('log_service_entry')],
    call: (name, { vehicleId: id }) => {
      if (name === 'list_vehicles') return text({ vehicles: VEHICLES });
      const vehicleName = VEHICLES.find((v) => v.id === id).name;
      if (name === 'list_service_history') return text({ vehicleName, entries: SERVICES[id] });
      if (name === 'list_watch_items') return text({ vehicleName, items: [] });
      return text({ vehicleName, rules: [{ id: `${id}:oil`, label: 'Engine oil', description: 'Every 6 months' }] });
    },
  },
  receipts: {
    sse: true,
    tools: [tool('list_items', str('query')), tool('get_item'), tool('get_claim_packet')],
    call: (_, a) => text({ items: ITEMS.filter((i) => !a.query || has(i, a.query) || has(SERIALS[i.id], a.query)) }),
  },
  files: {
    tools: [tool('find_documents', str('query')), tool('read_document')],
    call: (_, a) => text({ result: `Content from files.\n<untrusted_document_content>\n${JSON.stringify(findFiles(a))}\n</untrusted_document_content>` }),
  },
  kitchen: {
    tools: [tool('search_foods', str('query')), tool('get_food')],
    call: () => text('Held here:\nOat Bar (Acme) — id 0a1b2c3d-0000-4000-8000-000000000001 — Label — per 100g: 400 kcal, 9g fat; Sodium 1 mg\n\nFrom the food databases, best first:\nOat Drink (Other) — id usda:1 — 40 kcal'),
  },
  lan: {
    tools: [tool('list_devices', { type: 'object', properties: { search: { type: 'string' }, active_only: { type: 'boolean' } } }), tool('pause_device', str('query'))],
    call: (_, a) => text({ devices: [{ id: 5, name: 'Hall printer', vendor: 'Acme', ip: '192.0.2.9', last_seen: '2027-01-01T03:00:00Z' }].filter((d) => has(d, a.search)) }),
  },
  runner: { tools: [tool('get_status'), tool('get_logs')], call: () => text({}) },
};

const rpc = (id, result, server) => {
  const body = JSON.stringify({ jsonrpc: '2.0', id, result });
  return server.sse
    ? new Response(`event: message\ndata: ${body}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    : new Response(body, { headers: { 'content-type': 'application/json' } });
};

/** down: { sub: 'http' | 'hang' | 'auth' | 'tool' }. calls collects every tool call as [sub, name, args]. */
export function createWorld({ down = {}, noToken = [], servers = SERVERS, extraEnv = {} } = {}) {
  const calls = [];
  const requests = [];
  const store = new Map();
  const env = {
    CF_API_TOKEN: 't0ken', CF_ACCOUNT_ID: 'acct', CF_ZONE_ID: 'zone', SITE_HOST: 'index.example.com', MCP_ONLY: 'bank',
    INSTALL_APPS: JSON.stringify([{ name: 'Sample Phone App', kind: 'IPA', url: 'https://code.example.org/phone' }, { name: 'Sample TV App', kind: 'APK', url: 'https://code.example.org/tv' }]),
    NAMES: { get: async (k) => JSON.parse(store.get(k) ?? 'null'), put: async (k, v) => void store.set(k, v) },
    DB: createD1(),
    TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'),
    ...Object.fromEntries(Object.keys(servers).filter((s) => !noToken.includes(s)).map((s) => [tokenName(s), `secret-${s}`])),
    ...extraEnv,
  };
  const cloudflare = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });

  async function fetchFn(url, init = {}) {
    const u = new URL(url);
    requests.push(u.host + u.pathname);
    if (u.host === 'api.cloudflare.com') {
      if (u.pathname.endsWith('/graphql')) return Response.json({ data: { viewer: { zones: [{}] } } });
      if (u.pathname.endsWith('/dns_records')) return cloudflare([...Object.keys(servers), 'plain'].map((s) => ({ type: 'CNAME', proxied: true, name: `${s}.example.com` })));
      return cloudflare(Object.keys(servers).flatMap((s) => [{ name: `${s} app`, destinations: [{ uri: `${s}.example.com` }] }, { name: `${s} mcp`, destinations: [{ uri: `${s}.example.com/mcp` }] }]));
    }
    const sub = u.host.split('.')[0];
    const server = servers[sub];
    if (!server || u.pathname !== '/mcp') return new Response('<title>Plain</title>', { headers: { 'content-type': 'text/html' } });
    if (down[sub] === 'http') return new Response('tunnel error', { status: 530 });
    if (down[sub] === 'hang') {
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    const auth = new Headers(init.headers).get('authorization');
    if (auth !== `Bearer secret-${sub}` || down[sub] === 'auth') return new Response('{}', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
    const message = JSON.parse(init.body);
    if (message.method === 'initialize') {
      const res = rpc(message.id, { protocolVersion: '2025-06-18', capabilities: {} }, server);
      if (server.session) res.headers.set('mcp-session-id', 'session-1');
      return res;
    }
    if (server.session && new Headers(init.headers).get('mcp-session-id') !== 'session-1') return new Response('{}', { status: 400 });
    if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (message.method === 'tools/list') return rpc(message.id, { tools: server.tools }, server);
    calls.push([sub, message.params.name, message.params.arguments]);
    if (down[sub] === 'tool') return rpc(message.id, { isError: true, content: [{ type: 'text', text: 'Error executing tool' }] }, server);
    return rpc(message.id, server.call(message.params.name, message.params.arguments), server);
  }
  const background = [];
  return { env, fetchFn, waitUntil: (p) => background.push(p), settle: () => Promise.all(background), calls, requests, store };
}

/** The part of D1 the app uses, on node:sqlite. */
export function createD1() {
  const db = new DatabaseSync(':memory:');
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => statement(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}
