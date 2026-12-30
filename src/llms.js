const GRAPHQL = 'https://api.cloudflare.com/client/v4/graphql';
const DAY_MS = 86400000;
export const LLM_DAYS = 7;

/** How each AI app names itself when it calls an MCP server. */
const LLMS = [
  { name: 'Claude', agent: /^claude/i, filter: '{userAgent_like:"Claude%"},{userAgent_like:"claude%"}' },
  { name: 'Gemini', agent: /^google$/i, filter: '{userAgent:"Google"}' },
  { name: 'Meta Muse', agent: /^muse/i, filter: '{userAgent_like:"Muse%"}' },
];

/** Cloudflare's free plan allows one day per query, so each day is its own field. Only accepted calls count. */
function buildQuery(now) {
  const time = (daysAgo) => new Date(now - daysAgo * DAY_MS).toISOString();
  const days = Array.from({ length: LLM_DAYS }, (_, d) =>
    `d${d}:httpRequestsAdaptiveGroups(limit:1000,filter:{datetime_geq:"${time(d + 1)}",datetime_lt:"${time(d)}",` +
    `clientRequestPath:"/mcp",edgeResponseStatus_lt:300,OR:[${LLMS.map((l) => l.filter).join(',')}]})` +
    '{dimensions{clientRequestHTTPHost userAgent}}');
  return `query($zone:string!){viewer{zones(filter:{zoneTag:$zone}){${days.join(' ')}}}}`;
}

async function queryZone(env, fetchFn, now) {
  const res = await fetchFn(GRAPHQL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: buildQuery(now), variables: { zone: env.CF_ZONE_ID } }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) {
    res.body?.cancel?.().catch(() => {});
    throw new Error(`Cloudflare analytics returned HTTP ${res.status}`);
  }
  const body = await res.json();
  const zone = body.data?.viewer?.zones?.[0];
  if (body.errors?.length || !zone) throw new Error(`Cloudflare analytics: ${body.errors?.[0]?.message ?? 'no zone'}`);
  return zone;
}

/** Host -> names of the AI apps whose MCP calls succeeded in the last LLM_DAYS days. */
export async function llmsByHost(env, fetchFn, now = Date.now()) {
  // The first query after a quiet spell can take over 4 seconds; a repeat is fast, so one failure gets one retry.
  const zone = await queryZone(env, fetchFn, now).catch((err) => {
    console.warn('AI app lookup failed, retrying once:', err.message);
    return queryZone(env, fetchFn, now);
  });
  const seen = new Map();
  for (const row of Object.values(zone).flat()) {
    const dimensions = row?.dimensions;
    if (!dimensions?.userAgent || !dimensions?.clientRequestHTTPHost) continue;
    const llm = LLMS.find((l) => l.agent.test(dimensions.userAgent));
    if (!llm) continue;
    const host = dimensions.clientRequestHTTPHost.toLowerCase();
    seen.set(host, (seen.get(host) ?? new Set()).add(llm.name));
  }
  return new Map([...seen].map(([host, names]) => [host, [...names].sort()]));
}
