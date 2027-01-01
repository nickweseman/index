// Cloudflare Access is the gate for people. This checks its signature again, so search and the OAuth approval page stay
// closed if the Access app is ever removed or misconfigured.
const keyCache = new Map();
const KEY_TTL_MS = 60 * 60 * 1000;

const bytes = (b64u) => Uint8Array.from(atob(b64u.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (b64u) => JSON.parse(new TextDecoder().decode(bytes(b64u)));

async function keysOf(team, fetchFn) {
  const saved = keyCache.get(team);
  if (saved && Date.now() - saved.at < KEY_TTL_MS) return saved.keys;
  const res = await fetchFn(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Access keys returned HTTP ${res.status}`);
  const { keys } = await res.json();
  keyCache.set(team, { at: Date.now(), keys });
  return keys;
}

/** True only for a request that passed this site's own Access app. Fails closed. */
export async function passedAccess(request, env, fetchFn) {
  // Local development only: a Worker on Cloudflare never sees a loopback host.
  if (env.SEARCH_DEV === '1' && ['localhost', '127.0.0.1'].includes(new URL(request.url).hostname)) return true;
  const team = env.ACCESS_TEAM_DOMAIN;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!team || !env.ACCESS_AUD || !token) return false;
  try {
    const [head, body, signature] = token.split('.');
    const { kid, alg } = json(head);
    if (alg !== 'RS256') return false;
    const jwk = (await keysOf(team, fetchFn)).find((k) => k.kid === kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(signature), new TextEncoder().encode(`${head}.${body}`)))) return false;
    const claims = json(body);
    return [claims.aud].flat().includes(env.ACCESS_AUD) && claims.iss === `https://${team}` && claims.exp * 1000 > Date.now() && Boolean(claims.email);
  } catch (err) {
    console.error('Access check failed:', err.message);
    return false;
  }
}
