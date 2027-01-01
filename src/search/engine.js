// The federated search: which sources exist, what each can do, and one live fan-out per query. Nothing found is stored.
import { mapWithConcurrency, MAX_CONCURRENT_PROBES } from '../concurrency.js';
import { discover } from '../discover.js';
import { checkMcp } from '../health.js';
import { EXTERNAL_SOURCES, pickAdapter } from './adapters.js';
import { createClient } from './mcp-client.js';
import { SourceError, byRank, payloadOf, rank, rowsOf, toRecord } from './normalize.js';
import { queriesFor, stem } from './query.js';
import { saveToken, withTokens } from './tokens.js';

export const SOURCE_TIMEOUT_MS = 3000;
const HOSTS_KEY = 'search:hosts';
const TOOLS_KEY = 'search:tools';
const HOSTS_TTL_MS = 10 * 60 * 1000;
const TOOLS_TTL_MS = 6 * 60 * 60 * 1000;
const CALLS_PER_SOURCE = 3;
/** A source that takes one word at a time gets this many calls, or fewer when many sources share the request limit. */
const MAX_WORDS = 3;
const MAX_WORDS_WIDE = 2;
const WIDE = 10;
/** Workers Free allows 50 outgoing requests per invocation. Sources over the budget are reported, not dropped. */
export const REQUEST_BUDGET = 46;

export const tokenName = (sub) => `MCP_TOKEN_${sub.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;

/** At most 6 requests at once (the Workers connection limit) and a fixed number in total. */
export function limitFetch(fetchFn, budget = REQUEST_BUDGET, atOnce = MAX_CONCURRENT_PROBES) {
  let used = 0;
  let active = 0;
  const waiting = [];
  const limited = async (url, init) => {
    if (used >= budget) throw new SourceError('skipped', 'the request limit for one search was reached');
    used += 1;
    if (active >= atOnce) await new Promise((resolve) => waiting.push(resolve));
    active += 1;
    try {
      init?.signal?.throwIfAborted?.();
      return await fetchFn(url, init);
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
  limited.direct = fetchFn; // for the health probe, so a spent budget never looks like an outage
  return limited;
}

async function readKv(kv, key) {
  try {
    return (await kv?.get(key, 'json')) ?? null;
  } catch {
    return null;
  }
}

async function writeKv(kv, key, value) {
  try {
    await kv?.put(key, JSON.stringify(value));
  } catch (err) {
    console.error(`Saving ${key} failed:`, err.message);
  }
}

/** Every MCP host the index discovers (DNS + Access), plus hosted servers outside the zone. */
export async function loadSources(ctx, { refresh = false } = {}) {
  const { env, fetchFn, waitUntil } = ctx;
  const find = async () => {
    const { sites } = await discover(env, fetchFn);
    const hosts = sites.filter((s) => s.hasMcp).map(({ sub, host, name, mcpOnly }) => ({ sub, host, name, mcpOnly }));
    await writeKv(env.NAMES, HOSTS_KEY, { at: Date.now(), hosts });
    return hosts;
  };
  const saved = refresh ? null : await readKv(env.NAMES, HOSTS_KEY);
  let hosts = saved?.hosts;
  if (!hosts) hosts = await find();
  else if (Date.now() - saved.at > HOSTS_TTL_MS) waitUntil(find().catch((err) => console.error('Source refresh failed:', err.message)));
  const own = hosts.map((h) => ({ ...h, url: `https://${h.host}/mcp`, home: h.mcpOnly ? null : `https://${h.host}` }));
  const taken = new Set(own.map((s) => s.sub));
  return withTokens(env, [...own, ...EXTERNAL_SOURCES.filter((s) => !taken.has(s.sub))], tokenName);
}

/** Only what picking an adapter needs. */
const slimTool = ({ name, annotations, inputSchema }) => ({
  name,
  ...(annotations?.readOnlyHint === false ? { annotations: { readOnlyHint: false } } : {}),
  inputSchema: {
    required: inputSchema?.required ?? [],
    properties: Object.fromEntries(Object.entries(inputSchema?.properties ?? {}).map(([k, v]) => [k, { type: v?.type, anyOf: v?.anyOf?.map((x) => ({ type: x?.type })) }])),
  },
});

async function inspect(source, fetchFn, timeoutMs) {
  const started = Date.now();
  const client = createClient({ url: source.url, token: source.token, fetchFn, signal: AbortSignal.timeout(timeoutMs) });
  const tools = await client.listTools();
  return { at: Date.now(), ms: Date.now() - started, stateless: client.stateless, tools: tools.map(slimTool) };
}

/** Why a source failed, in words. A timeout is checked against the index's own health probe. */
async function explain(err, source, fetchFn, timeoutMs) {
  const known = err instanceof SourceError;
  if (!known) console.error(`Search of ${source.sub} failed:`, err?.message);
  const status = known ? err.status : 'error';
  let reason = known ? err.message : 'unexpected answer';
  if (reason === 'timed out') {
    const health = await checkMcp(source.host, fetchFn.direct ?? fetchFn, 1500);
    reason = `timed out after ${timeoutMs / 1000}s (health check: ${health.status === 'up' ? 'up, so it is slow' : health.status})`;
  }
  return { status, reason };
}

function requestsFor(call, plan, maxWords) {
  const args = { ...call.args };
  if (call.after && plan.after) args[call.after] = plan.after;
  if (call.before && plan.before) args[call.before] = plan.before;
  if (call.mode === 'local') {
    const extra = call.echo ? plan.identifiers.map((q) => ({ args: { ...args, [call.query]: q }, hit: q })) : [];
    return [{ args }, ...extra];
  }
  if (call.instead) {
    // These match part of a word, so the stem finds more. A type's own name puts that type first.
    const words = call.specific && plan.terms.length ? queriesFor(plan, plan.terms.length) : plan.terms;
    const kinds = plan.types.filter((t) => call.types?.includes(t) && t !== call.loose?.[0]);
    const query = [...new Set([...words.map((w) => (plan.identifiers.includes(w) ? w : stem(w))), ...kinds])].join(' ');
    return query ? [{ args: { ...args, [call.query]: query } }] : [];
  }
  const max = call.max ?? maxWords;
  const words = queriesFor(plan, max);
  const phrase = plan.terms.join(' ');
  const queries = call.phrase && plan.terms.length > 1 ? [phrase, ...words].slice(0, max) : words;
  return queries.map((q) => ({ args: { ...args, [call.query]: q } }));
}

const typesOf = (call) => call.types ?? [call.type];

/** Runs one adapter. Returns records, best first, and what could not be read. */
export async function runAdapter(adapter, { client, tools, plan, timeZone, maxWords = MAX_WORDS }) {
  const toolOf = (name) => tools.find((t) => t.name === name);
  const asked = (c) => (plan.types.length ? typesOf(c).some((t) => plan.types.includes(t)) : !c.when || c.when.test(plan.text));
  let calls = adapter.calls.filter(asked);
  // With nothing to search for ("everything since May"), only the listing tools can answer
  const own = calls.filter((c) => c.instead && requestsFor(c, plan, maxWords).length);
  const replaced = new Set(own.flatMap((c) => c.instead));
  calls = calls.filter((c) => (c.instead ? own.includes(c) : !replaced.has(c.tool)));
  let scopes = [{}];
  if (adapter.forEach && !replaced.has(adapter.forEach.tool)) {
    const { tool, items, id, arg } = adapter.forEach;
    const rows = rowsOf(payloadOf(await client.callTool(toolOf(tool), {})), { items });
    scopes = rows.filter((r) => r[id] != null).map((r) => ({ [arg]: r[id] }));
  }
  const jobs = scopes.flatMap((scope) => calls.flatMap((call) => requestsFor(call, plan, maxWords).map((r) => ({ call, hit: r.hit, args: { ...r.args, ...scope } }))));

  const found = new Map();
  const failures = [];
  const gaps = [];
  let undated = 0;
  let capped = false;
  await mapWithConcurrency(jobs, CALLS_PER_SOURCE, async ({ call, args, hit }) => {
    try {
      const root = payloadOf(await client.callTool(toolOf(call.tool), args));
      const rows = !call.only || call.only(root) ? rowsOf(root, call) : [];
      if (args.limit && rows.length >= args.limit) capped = true;
      if (call.gap && root?.[call.gap]) gaps.push([root[call.gap]].flat().join(', '));
      for (const row of rows) {
        const record = rank(toRecord(row, root, call, timeZone), plan, `${adapter.words} ${call.words ?? ''}`);
        if (plan.types.length && !plan.types.includes(record.type)) continue;
        if (hit) record.exact = true;
        if (!record.exact && !record.matched && plan.terms.length && (call.mode === 'local' || call.strict) && !call.loose?.includes(record.type)) continue;
        if (!record.score) record.score = 0.25; // matched by the source in a field it does not return
        const key = `${record.type}:${record.id || `${record.title}|${record.date}`}`;
        const before = found.get(key);
        if (!before || byRank(record, before) < 0) found.set(key, record);
      }
    } catch (err) {
      failures.push(err);
    }
  });
  if (failures.length && failures.length === jobs.length) throw failures[0];

  const results = [...found.values()].filter((r) => {
    if (!plan.after && !plan.before) return true;
    if (!r.date) {
      undated += 1;
      return false;
    }
    return (!plan.after || r.date >= plan.after) && (!plan.before || r.date < plan.before);
  });
  return { results: results.sort(byRank), undated, capped, failures, gaps };
}

const withoutToken = (source) => (source.tokenError ? { status: 'error', reason: 'its saved token could not be read' } : { status: 'no_token', reason: 'no token saved' });

async function searchSource(source, meta, plan, fetchFn, { timeoutMs, timeZone, maxWords }) {
  const started = Date.now();
  const base = { sub: source.sub, name: source.name, home: source.home ?? null, results: [] };
  const done = (extra) => ({ ...base, ms: Date.now() - started, ...extra });
  if (!source.token) return done(withoutToken(source));
  let fresh;
  try {
    if (!meta) meta = fresh = await inspect(source, fetchFn, timeoutMs);
    const adapter = pickAdapter(meta.tools);
    if (adapter?.slow) timeoutMs *= 2;
    if (!adapter) return done({ status: 'no_search_tool', reason: 'it has no search tool', fresh });
    if (plan.types.length && !adapter.calls.some((c) => typesOf(c).some((t) => plan.types.includes(t)))) return done({ status: 'filtered', fresh });
    const client = createClient({ url: source.url, token: source.token, fetchFn, stateless: meta.stateless, signal: AbortSignal.timeout(timeoutMs) });
    const { results, undated, capped, failures, gaps } = await runAdapter(adapter, { client, tools: meta.tools, plan, timeZone, maxWords });
    const partial = failures.length ? await explain(failures[0], source, fetchFn, timeoutMs) : gaps.length ? { reason: `not searched: ${gaps.join('; ')}` } : null;
    return done({
      status: partial ? 'partial' : 'ok',
      ...(partial ? { reason: partial.reason } : {}),
      results: results.map((r) => ({ ...r, link: r.link?.startsWith('/') ? (source.home ? source.home + r.link : null) : r.link })),
      total: results.length, capped, undated, detail: adapter.detail ?? null, fresh,
    });
  } catch (err) {
    return done({ ...(await explain(err, source, fetchFn, timeoutMs)), fresh });
  }
}

const matchesSource = (source, wanted) => source.sub === wanted || source.name.toLowerCase().includes(wanted);

/** ctx: { env, fetchFn, waitUntil }. Every discovered source is in the answer, with a status. */
export async function searchAll(ctx, plan, { timeoutMs = SOURCE_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const fetchFn = limitFetch(ctx.fetchFn);
  const inner = { ...ctx, fetchFn };
  const all = await loadSources(inner);
  const selected = plan.sources.length ? all.filter((s) => plan.sources.some((w) => matchesSource(s, w))) : all;
  const unknown = plan.sources.filter((w) => !all.some((s) => matchesSource(s, w)));
  const metas = (await readKv(ctx.env.NAMES, TOOLS_KEY)) ?? {};
  const sources = await mapWithConcurrency(selected, MAX_CONCURRENT_PROBES, (s) =>
    searchSource(s, metas[s.sub], plan, fetchFn, { timeoutMs, timeZone: ctx.env.TIME_ZONE || 'America/Chicago', maxWords: selected.length > WIDE ? MAX_WORDS_WIDE : MAX_WORDS }),
  );

  const learned = {};
  for (const s of sources) {
    if (s.fresh) learned[s.sub] = s.fresh;
    delete s.fresh;
  }
  // Oldest first: a wide search leaves only a few requests for this
  const stale = selected.filter((s) => s.token && metas[s.sub] && Date.now() - metas[s.sub].at > TOOLS_TTL_MS).sort((a, b) => metas[a.sub].at - metas[b.sub].at).slice(0, 3);
  if (Object.keys(learned).length || stale.length) {
    ctx.waitUntil(
      (async () => {
        for (const s of stale) {
          const meta = await inspect(s, fetchFn, timeoutMs).catch(() => null);
          if (meta) learned[s.sub] = meta;
        }
        if (Object.keys(learned).length) await writeKv(ctx.env.NAMES, TOOLS_KEY, { ...metas, ...learned });
      })(),
    );
  }
  const best = (s) => (s.results.length ? (s.results[0].exact ? 1000 : 0) + s.results[0].score : -1);
  sources.sort((a, b) => best(b) - best(a) || a.name.localeCompare(b.name));
  return { plan, sources, unknown, available: unknown.length ? all.map((s) => s.sub) : undefined, ms: Date.now() - started };
}

/** The registry: adapter, health and latency per source. `refresh` asks every server again instead of using saved answers. */
export async function listSources(ctx, { refresh = false, timeoutMs = SOURCE_TIMEOUT_MS } = {}) {
  const fetchFn = limitFetch(ctx.fetchFn);
  const sources = await loadSources({ ...ctx, fetchFn }, { refresh });
  const metas = (await readKv(ctx.env.NAMES, TOOLS_KEY)) ?? {};
  let changed = false;
  const rows = await mapWithConcurrency(sources, MAX_CONCURRENT_PROBES, async (source) => {
    const row = { sub: source.sub, name: source.name, host: source.host, secret: tokenName(source.sub), via: source.via, external: Boolean(source.external) };
    if (!source.token) {
      const health = refresh ? (await checkMcp(source.host, fetchFn, timeoutMs)).status : 'not checked';
      return { ...row, ...withoutToken(source), health };
    }
    let meta = metas[source.sub];
    if (refresh || !meta) {
      try {
        meta = await inspect(source, fetchFn, timeoutMs);
        metas[source.sub] = meta;
        changed = true;
      } catch (err) {
        const why = await explain(err, source, fetchFn, timeoutMs);
        return { ...row, ...why, health: why.status === 'unreachable' ? 'down' : 'up' };
      }
    }
    const adapter = pickAdapter(meta.tools);
    const seen = { health: 'up', ms: meta.ms, checkedAt: new Date(meta.at).toISOString(), toolCount: meta.tools.length };
    if (!adapter) return { ...row, ...seen, status: 'no_search_tool', reason: 'it has no search tool' };
    return { ...row, ...seen, status: 'ok', adapter: adapter.id, tools: adapter.calls.map((c) => c.tool), types: [...new Set(adapter.calls.flatMap(typesOf))] };
  });
  if (changed) await writeKv(ctx.env.NAMES, TOOLS_KEY, metas);
  return rows;
}

/** Tries a pasted token against its source and saves it only if it works. The address comes from discovery, never the page. */
export async function connectSource(ctx, sub, token, { timeoutMs = 8000 } = {}) {
  const fetchFn = limitFetch(ctx.fetchFn);
  const find = async (refresh) => (await loadSources({ ...ctx, fetchFn }, { refresh })).find((s) => s.sub === sub);
  const source = (await find(false)) ?? (await find(true));
  if (!source) return { ok: false, reason: 'index has not found this MCP' };
  let meta;
  try {
    meta = await inspect({ ...source, token }, fetchFn, timeoutMs);
  } catch (err) {
    return { ok: false, reason: (await explain(err, source, fetchFn, timeoutMs)).reason };
  }
  await saveToken(ctx.env, source, token);
  await writeKv(ctx.env.NAMES, TOOLS_KEY, { ...((await readKv(ctx.env.NAMES, TOOLS_KEY)) ?? {}), [sub]: meta });
  return { ok: true, name: source.name, searchable: Boolean(pickAdapter(meta.tools)) };
}
