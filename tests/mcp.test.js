import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passedAccess } from '../src/search/access.js';
import { sha256Base64url, sha256Hex } from '../src/search/crypto.js';
import { handleMcp } from '../src/search/mcp-server.js';
import { handleAuthorize, handleMetadata, handleRegister, handleToken } from '../src/search/oauth.js';
import { createWorld } from './support/world.js';

const SITE = 'https://index.example.com';
const TEAM = 'team.example.net';
const STATIC = 'static-token';
const RETURN = 'https://agent.example.org/callback';
const VERIFIER = 'v'.repeat(50);
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
async function accessToken(claims = {}) {
  const head = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ aud: ['aud1'], iss: `https://${TEAM}`, exp: Date.now() / 1000 + 60, email: 'owner@example.com', ...claims })}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(head));
  return `${head}.${Buffer.from(signature).toString('base64url')}`;
}

async function setup() {
  const world = createWorld({ extraEnv: { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: 'aud1', MCP_BEARER_TOKEN_HASH: await sha256Hex(STATIC) } });
  const fetchFn = async (url, init) => (new URL(url).host === TEAM ? Response.json({ keys: [jwk] }) : world.fetchFn(url, init));
  return { ...world, fetchFn };
}
const rpc = (token, method, params, headers = {}) =>
  new Request(`${SITE}/mcp`, { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
const form = (path, values, headers) => new Request(`${SITE}${path}`, { method: 'POST', headers, body: new URLSearchParams(values) });

async function register(env, extra = {}) {
  const res = await handleRegister(new Request(`${SITE}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Agent <b>', redirect_uris: [RETURN], token_endpoint_auth_method: 'none', ...extra }) }), env);
  return { res, client: await res.json() };
}
async function approve(world, clientId, changes = {}, decision = 'approve') {
  const params = { response_type: 'code', client_id: clientId, redirect_uri: RETURN, code_challenge: await sha256Base64url(VERIFIER), code_challenge_method: 'S256', state: 's1', scope: 'search:read', resource: `${SITE}/mcp`, ...changes };
  const headers = { 'cf-access-jwt-assertion': await accessToken() };
  const shown = await handleAuthorize(new Request(`${SITE}/oauth/authorize?${new URLSearchParams(params)}`, { headers }), world.env, world.fetchFn);
  if (shown.status !== 200) return { shown };
  const csrf = /name="csrf" value="([^"]+)"/.exec(await shown.text())[1];
  const cookie = shown.headers.get('set-cookie').split(';')[0];
  const post = (values, h) => handleAuthorize(form('/oauth/authorize', { ...params, decision, csrf, ...values }, { ...headers, cookie, ...h }), world.env, world.fetchFn);
  return { shown, post, done: await post() };
}
const codeOf = (res) => new URL(res.headers.get('location')).searchParams.get('code');
const exchange = (env, clientId, values) => handleToken(form('/oauth/token', { grant_type: 'authorization_code', client_id: clientId, redirect_uri: RETURN, code_verifier: VERIFIER, ...values }), env);

test('without a valid token /mcp answers 401 and says where to sign in', async () => {
  const world = await setup();
  for (const token of [null, 'wrong']) {
    const res = await handleMcp(rpc(token, 'tools/list'), world);
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate'), /^Bearer .*resource_metadata="https:\/\/index\.example\.com\/\.well-known\/oauth-protected-resource"/);
  }
  assert.equal(world.calls.length, 0);
});

test('the static bearer token initializes, lists tools and searches', async () => {
  const world = await setup();
  const ask = async (method, params) => (await (await handleMcp(rpc(STATIC, method, params), world)).json()).result;
  assert.equal((await ask('initialize', { protocolVersion: '2025-03-26' })).protocolVersion, '2025-03-26');
  const { tools } = await ask('tools/list');
  assert.deepEqual(tools.map((t) => [t.name, t.annotations.readOnlyHint]), [['search_all', true], ['list_sources', true]]);
  const found = await ask('tools/call', { name: 'search_all', arguments: { query: 'equinox', sources: ['garage'], per_source: 2 } });
  assert.match(found.content[0].text, /## garage[\s\S]*\+ 9 more in garage/);
  assert.match((await ask('tools/call', { name: 'list_sources', arguments: {} })).content[0].text, /runner \| Runner app \| no_search_tool/);
  assert.equal((await ask('tools/call', { name: 'search_all', arguments: {} })).isError, true);
});

test('bad methods, origins and bodies are refused; notifications get 202', async () => {
  const world = await setup();
  const auth = { authorization: `Bearer ${STATIC}` };
  assert.equal((await handleMcp(new Request(`${SITE}/mcp`, { headers: auth }), world)).status, 405);
  assert.equal((await handleMcp(rpc(STATIC, 'ping', {}, { origin: 'https://evil.example.org' }), world)).status, 403);
  assert.equal((await handleMcp(new Request(`${SITE}/mcp`, { method: 'POST', headers: auth, body: '{' }), world)).status, 400);
  assert.equal((await handleMcp(new Request(`${SITE}/mcp`, { method: 'POST', headers: auth, body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' }), world)).status, 202);
  assert.equal((await (await handleMcp(rpc(STATIC, 'tools/call', { name: 'delete_all' }), world)).json()).error.code, -32602);
});

test('discovery documents use the custom domain', async () => {
  const { env } = await setup();
  const resource = await handleMetadata('oauth-protected-resource', env).json();
  assert.deepEqual([resource.resource, resource.authorization_servers], [`${SITE}/mcp`, [SITE]]);
  const server = await handleMetadata('oauth-authorization-server', env).json();
  assert.equal(server.issuer, SITE);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  assert.equal(handleMetadata('other', env).status, 404);
});

test('the whole OAuth flow: register, approve, token, search, refresh', async () => {
  const world = await setup();
  const { res, client } = await register(world.env);
  assert.equal(res.status, 201);
  const { shown, done } = await approve(world, client.client_id);
  assert.equal(shown.status, 200);
  assert.match(shown.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const target = new URL(done.headers.get('location'));
  assert.deepEqual([target.origin + target.pathname, target.searchParams.get('state')], [RETURN, 's1']);

  const first = await (await exchange(world.env, client.client_id, { code: codeOf(done) })).json();
  assert.equal(first.scope, 'search:read');
  assert.equal((await handleMcp(rpc(first.access_token, 'tools/list'), world)).status, 200);
  assert.equal((await handleMcp(rpc(first.refresh_token, 'tools/list'), world)).status, 401, 'a refresh token is not an access token');

  const refresh = (token) => handleToken(form('/oauth/token', { grant_type: 'refresh_token', client_id: client.client_id, refresh_token: token }), world.env);
  const second = await (await refresh(first.refresh_token)).json();
  assert.equal((await handleMcp(rpc(second.access_token, 'ping'), world)).status, 200);
  assert.equal((await refresh(first.refresh_token)).status, 400, 'reuse');
  assert.equal((await handleMcp(rpc(second.access_token, 'ping'), world)).status, 401, 'reuse ends the whole family');
  assert.equal((await refresh(second.refresh_token)).status, 400);
  assert.equal((await handleMcp(rpc(STATIC, 'ping'), world)).status, 200, 'the static token is not affected');
});

test('a replayed code ends the tokens it gave; a wrong verifier or address gets nothing', async () => {
  const world = await setup();
  const { client } = await register(world.env);
  const code = codeOf((await approve(world, client.client_id)).done);
  const token = await (await exchange(world.env, client.client_id, { code })).json();
  assert.equal((await exchange(world.env, client.client_id, { code })).status, 400);
  assert.equal((await handleMcp(rpc(token.access_token, 'ping'), world)).status, 401);
  for (const wrong of [{ code_verifier: 'w'.repeat(50) }, { redirect_uri: 'https://other.example.org/' }, { resource: 'https://other.example.org/mcp' }]) {
    const fresh = codeOf((await approve(world, client.client_id)).done);
    assert.equal((await exchange(world.env, client.client_id, { code: fresh, ...wrong })).status, 400);
  }
});

test('expired, wrong-audience and wrong-scope tokens are refused', async () => {
  const world = await setup();
  const { client } = await register(world.env);
  const make = async () => (await (await exchange(world.env, client.client_id, { code: codeOf((await approve(world, client.client_id)).done) })).json()).access_token;
  for (const [sql, status] of [['expires = 1', 401], ["aud = 'https://other.example.com/mcp'", 401], ["scope = 'other:read'", 403]]) {
    const token = await make();
    await world.env.DB.prepare(`UPDATE oauth_tokens SET ${sql} WHERE hash = ?`).bind(await sha256Hex(token)).run();
    assert.equal((await handleMcp(rpc(token, 'ping'), world)).status, status, sql);
  }
});

test('approval needs Access, PKCE S256, the registered address and the form\'s own token', async () => {
  const world = await setup();
  const { client } = await register(world.env);
  assert.equal((await handleAuthorize(new Request(`${SITE}/oauth/authorize?client_id=${client.client_id}`), world.env, world.fetchFn)).status, 403);
  assert.match((await approve(world, client.client_id, { code_challenge_method: 'plain' })).shown.headers.get('location'), /error=invalid_request/);
  assert.match((await approve(world, client.client_id, { scope: 'search:write' })).shown.headers.get('location'), /error=invalid_scope/);
  assert.equal((await approve(world, client.client_id, { redirect_uri: 'https://evil.example.org/' })).shown.status, 400);
  assert.equal((await approve(world, 'nobody')).shown.status, 400);
  const { post } = await approve(world, client.client_id, {}, 'deny');
  assert.match((await post()).headers.get('location'), /error=access_denied/);
  assert.equal((await post({ csrf: 'guess', decision: 'approve' })).status, 403);
  assert.equal((await post({ decision: 'approve' }, { origin: 'https://evil.example.org' })).status, 403);
});

test('client secrets are checked, registrations are validated and limited', async () => {
  const world = await setup();
  assert.equal((await register(world.env, { redirect_uris: ['http://evil.example.org/'] })).res.status, 400);
  const { client } = await register(world.env, { token_endpoint_auth_method: 'client_secret_post' });
  const code = codeOf((await approve(world, client.client_id)).done);
  assert.equal((await exchange(world.env, client.client_id, { code })).status, 401);
  assert.equal((await exchange(world.env, client.client_id, { code, client_secret: client.client_secret })).status, 200);
  const statuses = [];
  for (let i = 0; i < 10; i++) statuses.push((await register(world.env)).res.status);
  assert.deepEqual([statuses[0], statuses.at(-1)], [201, 429]);
});

test('the Access check accepts only a valid signature for this app', async () => {
  const { env, fetchFn } = await setup();
  const check = async (token) => passedAccess(new Request(SITE, { headers: token ? { 'cf-access-jwt-assertion': token } : {} }), env, fetchFn);
  assert.equal(await check(await accessToken()), true);
  for (const claims of [{ aud: ['other'] }, { iss: 'https://evil.example.net' }, { exp: 1 }, { email: undefined }]) assert.equal(await check(await accessToken(claims)), false);
  const [head, , signature] = (await accessToken()).split('.');
  assert.equal(await check(`${head}.${b64({ aud: ['aud1'], iss: `https://${TEAM}`, exp: 9e9, email: 'x@example.com' })}.${signature}`), false);
  assert.equal(await check(null), false);
});
