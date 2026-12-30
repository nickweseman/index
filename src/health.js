import { MAX_CONCURRENT_PROBES, mapWithConcurrency } from './concurrency.js';
import { isValidHost } from './names.js';

export const HEALTH_TIMEOUT_MS = 3000;
const MAX_TARGETS = 100;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

function isAccessRedirect(res) {
  if (res.status < 300 || res.status >= 400) return false;
  const loc = (res.headers.get('location') ?? '').toLowerCase();
  return loc.includes('cloudflareaccess.com') || loc.includes('/cdn-cgi/access/login');
}

function isAccessBlock(res) {
  if (res.status !== 403) return false;
  const auth = (res.headers.get('www-authenticate') ?? '').toLowerCase();
  return auth.includes('cloudflare-access') || Boolean(res.headers.get('cf-access-domain'));
}

function serviceTokenHeaders(env) {
  const id = typeof env?.CF_ACCESS_CLIENT_ID === 'string' ? env.CF_ACCESS_CLIENT_ID.trim() : '';
  const secret = typeof env?.CF_ACCESS_CLIENT_SECRET === 'string' ? env.CF_ACCESS_CLIENT_SECRET.trim() : '';
  if (!id || !secret) return undefined;
  return {
    'CF-Access-Client-Id': id,
    'CF-Access-Client-Secret': secret,
  };
}

export function hasServiceToken(env) {
  return Boolean(serviceTokenHeaders(env));
}

function errorDetail(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'Timed out';
  return 'Unreachable';
}

export async function checkDashboard(host, env, fetchFn, timeoutMs = HEALTH_TIMEOUT_MS) {
  try {
    const headers = serviceTokenHeaders(env);
    const init = {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      ...(headers ? { headers } : {}),
    };
    const res = await fetchFn(`https://${host}/`, init);
    res.body?.cancel?.().catch(() => {});

    if (isAccessRedirect(res) || isAccessBlock(res)) {
      return { status: 'access', code: res.status, detail: 'Protected by Cloudflare Access' };
    }
    if ((res.status >= 200 && res.status < 400) || res.status === 401 || res.status === 403) {
      return { status: 'up', code: res.status, detail: `HTTP ${res.status}` };
    }
    return { status: 'down', code: res.status, detail: `HTTP ${res.status}` };
  } catch (err) {
    return { status: 'down', detail: errorDetail(err) };
  }
}

export async function checkMcp(host, fetchFn, timeoutMs = HEALTH_TIMEOUT_MS) {
  try {
    const res = await fetchFn(`https://${host}/mcp`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    res.body?.cancel?.().catch(() => {});

    if (res.status === 401 && /^bearer\b/i.test(res.headers.get('www-authenticate') ?? '')) {
      return { status: 'up', code: res.status, detail: 'MCP responding' };
    }
    if (isAccessRedirect(res) || isAccessBlock(res)) {
      return { status: 'access', code: res.status, detail: 'Protected by Cloudflare Access' };
    }
    return { status: 'down', code: res.status, detail: `HTTP ${res.status}` };
  } catch (err) {
    return { status: 'down', detail: errorDetail(err) };
  }
}

export async function handleHealthCheck(request, env, fetchFn) {
  if (request.headers.get('x-requested-with') !== 'fetch') {
    return jsonResponse({ error: 'Missing required header.' }, 403);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  const rawTargets = Array.isArray(body?.targets) ? body.targets : null;
  if (!rawTargets) {
    return jsonResponse({ error: 'Expected targets array.' }, 400);
  }

  const seen = new Set();
  const targets = [];
  for (const item of rawTargets) {
    if (targets.length >= MAX_TARGETS) break;
    const host = typeof item?.host === 'string' ? item.host.trim().toLowerCase() : '';
    if (!isValidHost(host, env?.SITE_HOST) || seen.has(host)) continue;
    seen.add(host);
    targets.push({
      host,
      dashboard: item.dashboard !== false,
      mcp: Boolean(item.mcp),
    });
  }

  const results = Object.fromEntries(targets.map(({ host }) => [host, {}]));
  const probes = [];
  for (const { host, dashboard, mcp } of targets) {
    if (dashboard) probes.push({ host, kind: 'dashboard' });
    if (mcp) probes.push({ host, kind: 'mcp' });
  }

  await mapWithConcurrency(probes, MAX_CONCURRENT_PROBES, async ({ host, kind }) => {
    results[host][kind] =
      kind === 'dashboard' ? await checkDashboard(host, env, fetchFn) : await checkMcp(host, fetchFn);
  });

  return jsonResponse({
    ok: true,
    hasServiceToken: Boolean(serviceTokenHeaders(env)),
    checkedAt: new Date().toISOString(),
    results,
  });
}
