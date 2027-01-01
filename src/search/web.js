// The debug view at /search and its two endpoints. People rarely use it: agents call /mcp.
import { HEADERS } from '../handle.js';
import { layout } from '../page.js';
import { passedAccess } from './access.js';
import { listSources, searchAll } from './engine.js';
import { MAX_PER_SOURCE } from './format.js';
import { buildPlan } from './query.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });

const STYLE = `<style>
#q-form{display:flex;gap:.5rem;margin-bottom:.5rem}
#q{flex:1;min-width:0;min-height:44px;padding:.5rem .8rem;border:1px solid var(--border-strong);border-radius:10px;background:var(--surface);color:var(--ink);font:inherit}
.hint,.note{color:var(--muted);font-size:.875rem;margin:.25rem 0}
.group{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:.9rem 1rem;margin:1rem 0}
.group h2{margin:0;font-size:1rem}
.group ul{list-style:none;margin:.5rem 0 0;padding:0}
.group li{padding:.5rem 0;border-top:1px solid var(--border);overflow-wrap:anywhere}
.group a{color:var(--accent)}
.meta{color:var(--muted);font-size:.8125rem}
.failed{background:var(--err-bg);color:var(--err-fg);border:1px solid var(--err-bd);border-radius:10px;padding:.6rem .8rem;margin:.75rem 0}
.failed p{margin:0}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:.875rem}
th,td{text-align:left;padding:.45rem .7rem .45rem 0;border-top:1px solid var(--border);vertical-align:top}
.s-ok{color:var(--ok-fg)}.s-bad{color:var(--down-fg)}
details summary{cursor:pointer;color:var(--accent);padding:.4rem 0}
</style>`;

export const renderSearch = (build) =>
  new Response(
    layout(
      `${STYLE}<form id="q-form" role="search"><input id="q" type="search" maxlength="300" autofocus autocomplete="off" aria-label="Search every source" placeholder="Search every source"><button class="btn-primary">Search</button></form>` +
        '<p class="hint">Filters: source:car type:service after:2026-01 before:2027</p>' +
        '<div id="results" aria-live="polite"></div>' +
        '<section class="group"><h2>Sources</h2><p class="note" id="sources-note">Loading…</p><div class="table-wrap"><table hidden><thead><tr><th>Source</th><th>Search</th><th>Health</th><th>Latency</th><th>Adapter and tools</th></tr></thead><tbody id="sources"></tbody></table></div>' +
        '<button type="button" class="btn-primary" id="recheck">Check all now</button></section>',
      build,
      'Debug view of the search_all MCP tool',
      'search.js',
      'Search',
    ),
    { headers: HEADERS },
  );

async function guarded(request, ctx, run) {
  if (request.headers.get('x-requested-with') !== 'fetch') return json({ error: 'Missing required header.' }, 403);
  if (!(await passedAccess(request, ctx.env, ctx.fetchFn))) return json({ error: 'The Cloudflare Access sign-in could not be confirmed.' }, 403);
  let body;
  try {
    body = JSON.parse((await request.text()).slice(0, 4096));
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  try {
    return await run(body ?? {});
  } catch (err) {
    console.error('Search failed:', err.message);
    return json({ error: 'Cloudflare did not return the list of sources, so nothing was searched.' }, 502);
  }
}

export const handleSearch = (request, ctx) =>
  guarded(request, ctx, async (body) => {
    const plan = buildPlan(body);
    if (!plan.terms.length) return json({ error: 'Type at least one word.' }, 400);
    const { sources, unknown, ms } = await searchAll(ctx, plan);
    return json({ plan, unknown, ms, sources: sources.map((s) => ({ ...s, results: s.results.slice(0, MAX_PER_SOURCE) })) });
  });

export const handleSources = (request, ctx) =>
  guarded(request, ctx, async (body) => json({ sources: await listSources(ctx, { refresh: body.refresh === true }) }));
