const API = 'https://api.cloudflare.com/client/v4';
const TITLE_TIMEOUT_MS = 2500;

async function listAll(path, token, fetchFn) {
  const items = [];
  for (let page = 1; ; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetchFn(`${API}${path}${sep}per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`Cloudflare API returned HTTP ${res.status}`);
    const body = await res.json();
    if (!body.success) throw new Error('Cloudflare API reported a failure');
    items.push(...body.result);
    if (page >= (body.result_info?.total_pages ?? 1)) return items;
  }
}

/** Proxied web hostnames directly or deeper under the zone, minus the apex, www and this site. */
export function hostsFromDns(records, siteHost) {
  const zone = siteHost.slice(siteHost.indexOf('.') + 1);
  const hosts = records
    .filter((r) => r.proxied && ['A', 'AAAA', 'CNAME'].includes(r.type))
    .map((r) => r.name.toLowerCase())
    .filter((h) => h.endsWith(`.${zone}`) && /^[a-z0-9.-]+$/.test(h))
    .filter((h) => h !== siteHost && h !== `www.${zone}`);
  return [...new Set(hosts)];
}

/** Host -> Access app name, only for apps that cover the whole host (not /mcp and similar paths). */
export function namesFromAccess(apps) {
  const names = new Map();
  for (const app of apps) {
    const uris = app.destinations?.length ? app.destinations.map((d) => d.uri) : [app.domain];
    for (const uri of uris) {
      const host = uri?.toLowerCase().replace(/\/\*?$/, '');
      if (host && !host.includes('/')) names.set(host, app.name);
    }
  }
  return names;
}

/** "my-app" -> "My app". Names that already contain a capital are left as they are. */
export function tidyName(name) {
  if (/[A-Z]/.test(name)) return name;
  const words = name.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Subdomains that serve only /mcp. Cloudflare cannot tell us this, so it is a setting: "one, two". */
export function parseMcpOnly(setting = '') {
  return new Set(setting.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };

export function titleFromHtml(html) {
  const raw = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
  return raw.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ENTITIES[e]).replace(/\s+/g, ' ').trim().slice(0, 60);
}

async function fetchTitle(host, fetchFn) {
  try {
    const res = await fetchFn(`https://${host}/`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TITLE_TIMEOUT_MS),
    });
    if (res.status !== 200 || !res.headers.get('content-type')?.includes('text/html')) return '';
    return titleFromHtml(await res.text());
  } catch {
    return '';
  }
}

/** DNS decides what is listed. Access names and page titles only make the labels nicer. */
export async function discover(env, fetchFn) {
  const accessLookup = listAll(`/accounts/${env.CF_ACCOUNT_ID}/access/apps`, env.CF_API_TOKEN, fetchFn).then(
    (apps) => ({ names: namesFromAccess(apps), ok: true }),
    () => ({ names: new Map(), ok: false }),
  );
  const records = await listAll(`/zones/${env.CF_ZONE_ID}/dns_records`, env.CF_API_TOKEN, fetchFn);
  const access = await accessLookup;
  const zone = env.SITE_HOST.slice(env.SITE_HOST.indexOf('.') + 1);
  const mcpOnly = parseMcpOnly(env.MCP_ONLY);

  const sites = await Promise.all(
    hostsFromDns(records, env.SITE_HOST).map(async (host) => {
      const sub = host.slice(0, -zone.length - 1);
      const name = access.names.get(host) || (await fetchTitle(host, fetchFn)) || sub;
      return { host, sub, name: tidyName(name), mcpOnly: mcpOnly.has(sub) };
    }),
  );
  sites.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return { sites, namesComplete: access.ok };
}
