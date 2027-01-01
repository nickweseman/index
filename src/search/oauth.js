// OAuth 2.1 for /mcp: discovery, dynamic client registration, an approval page behind Cloudflare Access, PKCE S256, and
// rotating refresh tokens. Every code and token is random and stored only as a SHA-256 hash.
import { passedAccess } from './access.js';
import { randomToken, sameText, sha256Base64url, sha256Hex } from './crypto.js';

export const SCOPE = 'search:read';
const CODE_TTL = 5 * 60;
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 30 * 24 * 60 * 60;
const MAX_CLIENTS = 50;
const MAX_REGISTRATIONS = 10; // per 10 minutes
const CSRF_COOKIE = '__Host-approve';

const now = () => Math.floor(Date.now() / 1000);
export const originOf = (env) => `https://${env.SITE_HOST.trim().toLowerCase()}`;
const resourceOf = (env) => `${originOf(env)}/mcp`;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, method TEXT NOT NULL, secret_hash TEXT, created INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS oauth_codes (hash TEXT PRIMARY KEY, client TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, family TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS oauth_tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client TEXT NOT NULL, family TEXT NOT NULL, scope TEXT NOT NULL, aud TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS source_tokens (sub TEXT PRIMARY KEY, iv TEXT NOT NULL, sealed TEXT NOT NULL, saved INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS oauth_tokens_family ON oauth_tokens (family)',
];
const ready = new WeakMap();

/** Creates the tables on first use, so a deploy has no migration step to run or to fail. */
export async function database(env) {
  if (!env.DB) throw new Error('The DB binding is missing');
  if (!ready.has(env.DB)) {
    const made = env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
    ready.set(env.DB, made);
    made.catch(() => ready.delete(env.DB));
  }
  await ready.get(env.DB);
  return {
    first: (sql, ...args) => env.DB.prepare(sql).bind(...args).first(),
    all: async (sql) => (await env.DB.prepare(sql).all()).results,
    run: (sql, ...args) => env.DB.prepare(sql).bind(...args).run(),
  };
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });
const fail = (error, description, status = 400, headers) => json({ error, error_description: description }, status, headers);

export async function checkAccessToken(env, hash) {
  if (!env.DB) return { ok: false, error: 'invalid_token' };
  const db = await database(env);
  const row = await db.first("SELECT scope, aud, expires FROM oauth_tokens WHERE hash = ? AND kind = 'access'", hash);
  if (!row || row.expires <= now() || row.aud !== resourceOf(env)) return { ok: false, error: 'invalid_token' };
  return row.scope.split(' ').includes(SCOPE) ? { ok: true } : { ok: false, error: 'insufficient_scope' };
}

export function handleMetadata(path, env) {
  const origin = originOf(env);
  if (/^oauth-protected-resource(\/mcp)?$/.test(path)) {
    return json({ resource: resourceOf(env), authorization_servers: [origin], scopes_supported: [SCOPE], bearer_methods_supported: ['header'] });
  }
  if (/^oauth-authorization-server(\/mcp)?$/.test(path)) {
    return json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: [SCOPE],
    });
  }
  return json({ error: 'not_found' }, 404);
}

function goodRedirect(uri) {
  try {
    const u = new URL(uri);
    if (u.hash || u.username || u.password) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
  } catch {
    return false;
  }
}

/** Open to anyone by design: a registration grants nothing until the owner approves it. */
export async function handleRegister(request, env) {
  const raw = await request.text();
  let body;
  try {
    body = raw.length <= 16384 ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  const redirects = body?.redirect_uris;
  if (!Array.isArray(redirects) || !redirects.length || redirects.length > 10 || !redirects.every((u) => typeof u === 'string' && u.length <= 500 && goodRedirect(u))) {
    return fail('invalid_redirect_uri', 'redirect_uris must be 1 to 10 https (or loopback http) addresses');
  }
  const method = body.token_endpoint_auth_method ?? 'client_secret_basic';
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) return fail('invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
  const db = await database(env);
  // Registrations the owner never approved do not count against the cap for long.
  await db.run('DELETE FROM oauth_clients WHERE created < ? AND id NOT IN (SELECT client FROM oauth_tokens)', now() - 24 * 60 * 60);
  const { recent } = await db.first('SELECT COUNT(*) AS recent FROM oauth_clients WHERE created > ?', now() - 600);
  if (recent >= MAX_REGISTRATIONS) return fail('temporarily_unavailable', 'Too many registrations, try again later', 429, { 'Retry-After': '600' });
  const { total } = await db.first('SELECT COUNT(*) AS total FROM oauth_clients');
  if (total >= MAX_CLIENTS) return fail('temporarily_unavailable', 'The client limit is reached', 503);

  const id = crypto.randomUUID();
  const secret = method === 'none' ? null : randomToken();
  const name = String(body.client_name ?? 'Unnamed app').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Unnamed app';
  await db.run(
    'INSERT INTO oauth_clients (id, name, redirects, method, secret_hash, created) VALUES (?, ?, ?, ?, ?, ?)',
    id, name, JSON.stringify(redirects), method, secret && (await sha256Hex(secret)), now(),
  );
  return json({
    client_id: id, client_id_issued_at: now(), client_name: name, redirect_uris: redirects, token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: SCOPE,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  }, 201);
}

/** A registered client, or the optional fixed one from the environment. */
async function findClient(env, db, id) {
  if (!id) return null;
  if (env.OAUTH_CLIENT_ID && id === env.OAUTH_CLIENT_ID) {
    return { id, name: 'Pre-set client', redirects: (env.OAUTH_CLIENT_REDIRECTS ?? '').split(',').map((s) => s.trim()).filter(Boolean), secretHash: env.OAUTH_CLIENT_SECRET_HASH || 'unset', method: 'client_secret_basic' };
  }
  const row = await db.first('SELECT * FROM oauth_clients WHERE id = ?', id);
  return row && { id, name: row.name, redirects: JSON.parse(row.redirects), secretHash: row.secret_hash, method: row.method };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title, body, status = 200, headers = {}) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>` +
      '<style>:root{color-scheme:light dark}body{font:1rem/1.5 system-ui,sans-serif;max-width:30rem;margin:3rem auto;padding:0 1rem}code{overflow-wrap:anywhere}button{font:inherit;padding:.6rem 1.1rem;margin-right:.5rem}</style>' +
      `</head><body><h1>${esc(title)}</h1>${body}</body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        // No form-action: browsers apply it to the redirect after the form, which would block the way back to the app.
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        ...headers,
      },
    },
  );
}

const PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

export async function handleAuthorize(request, env, fetchFn) {
  if (!(await passedAccess(request, env, fetchFn))) return page('Sign-in needed', '<p>This page only opens after the Cloudflare Access sign-in.</p>', 403);
  const isPost = request.method === 'POST';
  const form = isPost ? new URLSearchParams(await request.text()) : new URL(request.url).searchParams;
  const p = Object.fromEntries(PARAMS.map((k) => [k, form.get(k) ?? '']));
  const db = await database(env);
  const client = await findClient(env, db, p.client_id);
  // Until the address is known to be the client's own, errors stay on this page.
  if (!client) return page('Unknown app', '<p>This app is not registered here. Connect it again.</p>', 400);
  if (!client.redirects.includes(p.redirect_uri)) return page('Wrong return address', '<p>The return address is not one this app registered.</p>', 400);

  const back = (values) => {
    const url = new URL(p.redirect_uri);
    for (const [k, v] of Object.entries({ ...values, ...(p.state ? { state: p.state } : {}), iss: originOf(env) })) url.searchParams.set(k, v);
    return new Response(null, { status: 302, headers: { Location: url.href, 'Cache-Control': 'no-store', 'Set-Cookie': `${CSRF_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0` } });
  };
  if (p.response_type !== 'code') return back({ error: 'unsupported_response_type' });
  if (p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)) return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required' });
  if (p.resource && p.resource.replace(/\/$/, '') !== resourceOf(env) && p.resource.replace(/\/$/, '') !== originOf(env)) return back({ error: 'invalid_target' });
  if (p.scope && !p.scope.split(/\s+/).includes(SCOPE)) return back({ error: 'invalid_scope' });

  if (!isPost) {
    const csrf = randomToken();
    const hidden = [...PARAMS.map((k) => [k, p[k]]), ['csrf', csrf]].map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
    return page(
      'Approve Index Search',
      `<p><strong>${esc(client.name)}</strong> wants to search all of your apps, including transactions and email. It can read results. It cannot change anything.</p>` +
        `<p>It returns to <code>${esc(new URL(p.redirect_uri).origin)}</code>. Approve only if you started this.</p>` +
        `<form method="post" action="/oauth/authorize">${hidden}<button name="decision" value="approve">Approve</button><button name="decision" value="deny">Cancel</button></form>`,
      200,
      { 'Set-Cookie': `${CSRF_COOKIE}=${csrf}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=900` },
    );
  }
  const cookie = (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${CSRF_COOKIE}=`))?.slice(CSRF_COOKIE.length + 1);
  const from = request.headers.get('origin');
  if (!cookie || !sameText(cookie, form.get('csrf') ?? '') || (from && from !== 'null' && from !== new URL(request.url).origin)) {
    return page('This form expired', '<p>Start again from the app.</p>', 403);
  }
  if (form.get('decision') !== 'approve') return back({ error: 'access_denied' });
  const code = randomToken();
  await db.run(
    'INSERT INTO oauth_codes (hash, client, redirect, challenge, family, expires) VALUES (?, ?, ?, ?, ?, ?)',
    await sha256Hex(code), client.id, p.redirect_uri, p.code_challenge, crypto.randomUUID(), now() + CODE_TTL,
  );
  return back({ code });
}

async function issue(env, db, client, family) {
  const access = randomToken();
  const refresh = randomToken();
  const add = async (token, kind, ttl) =>
    db.run('INSERT INTO oauth_tokens (hash, kind, client, family, scope, aud, expires) VALUES (?, ?, ?, ?, ?, ?, ?)', await sha256Hex(token), kind, client, family, SCOPE, resourceOf(env), now() + ttl);
  await add(access, 'access', ACCESS_TTL);
  await add(refresh, 'refresh', REFRESH_TTL);
  await db.run('DELETE FROM oauth_tokens WHERE expires < ?', now());
  await db.run('DELETE FROM oauth_codes WHERE expires < ?', now() - 24 * 60 * 60);
  return json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope: SCOPE });
}

export async function handleToken(request, env) {
  const form = new URLSearchParams((await request.text()).slice(0, 16384));
  const basic = /^Basic\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  let id = form.get('client_id');
  let secret = form.get('client_secret');
  if (basic) {
    try {
      const [user, ...rest] = atob(basic).split(':');
      id = decodeURIComponent(user);
      secret = decodeURIComponent(rest.join(':'));
    } catch {
      return fail('invalid_client', 'Bad Basic credentials', 401);
    }
  }
  const db = await database(env);
  const client = await findClient(env, db, id);
  if (!client || (client.method !== 'none' && !sameText(await sha256Hex(secret ?? ''), client.secretHash))) {
    return fail('invalid_client', 'Unknown client or wrong secret', 401, { 'WWW-Authenticate': 'Basic realm="oauth"' });
  }
  const asked = form.get('resource')?.replace(/\/$/, '');
  if (asked && asked !== resourceOf(env) && asked !== originOf(env)) return fail('invalid_target', 'Unknown resource');
  const revoke = (family) => db.run('DELETE FROM oauth_tokens WHERE family = ?', family);

  if (form.get('grant_type') === 'authorization_code') {
    const hash = await sha256Hex(form.get('code') ?? '');
    // Claiming the code and reading it is one statement, so two requests cannot both win.
    const code = await db.first('UPDATE oauth_codes SET used = 1 WHERE hash = ? AND used = 0 RETURNING *', hash);
    if (!code) {
      const replayed = await db.first('SELECT family FROM oauth_codes WHERE hash = ?', hash);
      if (replayed) await revoke(replayed.family);
      return fail('invalid_grant', 'The code is unknown or was already used');
    }
    const verifier = form.get('code_verifier') ?? '';
    const proven = /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && sameText(await sha256Base64url(verifier), code.challenge);
    if (code.client !== client.id || code.expires <= now() || code.redirect !== form.get('redirect_uri') || !proven) {
      return fail('invalid_grant', 'The code does not match this request');
    }
    return issue(env, db, client.id, code.family);
  }

  if (form.get('grant_type') === 'refresh_token') {
    const hash = await sha256Hex(form.get('refresh_token') ?? '');
    const old = await db.first("UPDATE oauth_tokens SET used = 1 WHERE hash = ? AND kind = 'refresh' AND used = 0 AND client = ? AND expires > ? RETURNING family", hash, client.id, now());
    if (!old) {
      const reused = await db.first("SELECT family FROM oauth_tokens WHERE hash = ? AND kind = 'refresh'", hash);
      if (reused) await revoke(reused.family); // someone else may hold it, so end every token from that approval
      return fail('invalid_grant', 'The refresh token is unknown, expired or was already used');
    }
    return issue(env, db, client.id, old.family);
  }
  return fail('unsupported_grant_type', 'Use authorization_code or refresh_token');
}
