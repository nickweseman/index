export const CUSTOM_NAMES_KEY = 'custom-names';
export const MAX_NAME_LENGTH = 60;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isHostname(h) {
  if (!h || h.length > 253) return false;
  return h.split('.').every((label) => HOST_LABEL_RE.test(label));
}

export function isValidHost(host, siteHost) {
  if (typeof host !== 'string' || typeof siteHost !== 'string') return false;
  const h = host.trim().toLowerCase();
  const site = siteHost.trim().toLowerCase();
  const dot = site.indexOf('.');
  if (dot <= 0 || !isHostname(site) || !isHostname(h)) return false;
  const zone = site.slice(dot + 1);
  return h.endsWith(`.${zone}`) && h !== site && h !== `www.${zone}`;
}

export function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

export async function readCustomNames(kv) {
  if (!kv) return { names: new Map(), ok: true, enabled: false };
  try {
    const raw = await kv.get(CUSTOM_NAMES_KEY, 'json');
    const names = new Map();
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [host, value] of Object.entries(raw)) {
        const cleaned = cleanName(value);
        if (cleaned) names.set(host.toLowerCase(), cleaned.slice(0, MAX_NAME_LENGTH));
      }
    }
    return { names, ok: true, enabled: true };
  } catch (err) {
    console.error('Custom names read failed:', err.message);
    return { names: new Map(), ok: false, enabled: true };
  }
}

export async function handleNameUpdate(request, env) {
  if (!env?.NAMES) {
    return jsonResponse({ error: 'Custom names storage is not configured.' }, 503);
  }
  if (request.headers.get('x-requested-with') !== 'fetch') {
    return jsonResponse({ error: 'Missing required header.' }, 403);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  const host = typeof body?.host === 'string' ? body.host.trim().toLowerCase() : '';
  if (!isValidHost(host, env.SITE_HOST)) {
    return jsonResponse({ error: 'Invalid host.' }, 400);
  }

  const isDelete = request.method === 'DELETE';
  const rawName = isDelete ? '' : body?.name;
  if (!isDelete && rawName != null && typeof rawName !== 'string') {
    return jsonResponse({ error: 'Invalid name.' }, 400);
  }

  const name = cleanName(rawName ?? '');
  if (name.length > MAX_NAME_LENGTH) {
    return jsonResponse({ error: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` }, 400);
  }

  try {
    const existing = await env.NAMES.get(CUSTOM_NAMES_KEY, 'json');
    const map = {};
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      for (const [k, v] of Object.entries(existing)) {
        map[k.toLowerCase()] = v;
      }
    }
    if (name) {
      map[host] = name;
    } else {
      delete map[host];
    }
    await env.NAMES.put(CUSTOM_NAMES_KEY, JSON.stringify(map));
    return jsonResponse({ ok: true, host, name: name || null });
  } catch (err) {
    console.error('Custom names write failed:', err.message);
    return jsonResponse({ error: 'Could not save custom name.' }, 502);
  }
}
