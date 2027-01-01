import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listSources, searchAll } from '../src/search/engine.js';
import { buildPlan } from '../src/search/query.js';
import { handleConnect } from '../src/search/web.js';
import { createWorld } from './support/world.js';

const connect = async (world, body, headers = { 'x-requested-with': 'fetch' }, url = 'http://localhost:8788/api/connect') => {
  const res = await handleConnect(new Request(url, { method: 'POST', headers, body: JSON.stringify(body) }), world);
  return { status: res.status, body: await res.json() };
};
const garage = async (world) => (await searchAll(world, buildPlan({ query: 'equinox', sources: ['garage'] }))).sources[0];
const setup = (options = {}) => createWorld({ noToken: ['garage'], ...options, extraEnv: { SEARCH_DEV: '1', ...options.extraEnv } });

test('a pasted token is tried, saved encrypted, and used by the next search', async () => {
  const world = setup();
  assert.equal((await garage(world)).status, 'no_token');
  const { status, body } = await connect(world, { sub: 'garage', token: '  Bearer secret-garage\n' });
  assert.deepEqual([status, body], [200, { ok: true, name: 'Garage app', searchable: true }]);
  const found = await garage(world);
  assert.equal(found.status, 'ok');
  assert.ok(found.results.length);
  const row = await world.env.DB.prepare('SELECT * FROM source_tokens').first();
  assert.equal(row.sub, 'garage');
  assert.doesNotMatch(Buffer.from(row.sealed, 'base64').toString('latin1') + JSON.stringify(row) + [...world.store.values()].join(), /secret-garage/);
  const rows = await listSources(world);
  assert.equal(rows.find((r) => r.sub === 'garage').via, 'page');
  assert.equal(rows.find((r) => r.sub === 'bank').via, 'secret');
  assert.doesNotMatch(JSON.stringify(rows), /secret-garage|secret-bank/);
});

test('a token that does not work is not saved and does not replace a good one', async () => {
  const world = setup();
  const wrong = await connect(world, { sub: 'garage', token: 'wrong-token' });
  assert.equal(wrong.status, 422);
  assert.match(wrong.body.error, /Not saved: it refused the token/);
  assert.equal((await garage(world)).status, 'no_token');
  await connect(world, { sub: 'garage', token: 'secret-garage' });
  assert.equal((await connect(world, { sub: 'garage', token: 'wrong-token' })).status, 422);
  assert.equal((await garage(world)).status, 'ok');
  const down = setup({ down: { garage: 'http' } });
  assert.match((await connect(down, { sub: 'garage', token: 'secret-garage' })).body.error, /HTTP 530/);
});

test('disconnect removes the pasted token and falls back to a Cloudflare secret', async () => {
  const world = setup();
  await connect(world, { sub: 'garage', token: 'secret-garage' });
  await connect(world, { sub: 'garage', remove: true });
  assert.equal((await garage(world)).status, 'no_token');
  await connect(world, { sub: 'bank', token: 'secret-bank' });
  await connect(world, { sub: 'bank', remove: true });
  assert.equal((await listSources(world)).find((r) => r.sub === 'bank').via, 'secret');
});

test('tokens go only to addresses the index discovered', async () => {
  const world = setup();
  for (const sub of ['nowhere', 'evil.example.org', 'https://evil.example.org/']) {
    const { status, body } = await connect(world, { sub, token: 'secret-garage' });
    assert.equal(status, 422);
    assert.match(body.error, /has not found this MCP/);
  }
  assert.ok(world.requests.every((r) => r.startsWith('api.cloudflare.com') || r.split('/')[0].endsWith('.example.com')));
  assert.equal((await connect(world, { sub: 'garage', token: 'two words here' })).status, 400);
  assert.equal((await connect(world, { token: 'secret-garage' })).status, 400);
});

test('a saved token that cannot be read is an error, never "no token"', async () => {
  const world = setup();
  await connect(world, { sub: 'garage', token: 'secret-garage' });
  world.env.TOKEN_KEY = Buffer.alloc(32, 9).toString('base64');
  assert.deepEqual([(await garage(world)).status, (await garage(world)).reason], ['error', 'its saved token could not be read']);
  await world.env.DB.prepare("INSERT INTO source_tokens SELECT 'lan', iv, sealed, saved FROM source_tokens").run();
  world.env.TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
  delete world.env.MCP_TOKEN_LAN;
  assert.equal((await listSources(world)).find((r) => r.sub === 'lan').status, 'error', 'a token copied to another source does not decrypt');
});

test('connecting is closed without an Access sign-in, the header, or the key', async () => {
  const body = { sub: 'garage', token: 'secret-garage' };
  const real = 'https://index.example.com/api/connect';
  assert.equal((await connect(setup(), body, {})).status, 403);
  assert.equal((await connect(setup(), body, undefined, real)).status, 403);
  const noKey = setup({ extraEnv: { TOKEN_KEY: undefined } });
  assert.equal((await connect(noKey, body)).status, 503);
  assert.equal((await listSources(noKey)).find((r) => r.sub === 'bank').status, 'ok', 'Cloudflare secrets still work');
});
