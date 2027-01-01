// The compact text an agent reads. One header per source, one line per result, and every source accounted for.
import { snippet } from './normalize.js';

export const DEFAULT_PER_SOURCE = 5;
export const MAX_PER_SOURCE = 25;
const SNIPPET = 140;
const TITLE = 110;

const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** When every link is the same pattern with the ID in it, say it once in the header. */
export function linkPattern(results) {
  const links = results.map((r) => r.link);
  if (!links.length || links.some((l) => !l)) return null;
  if (links.every((l) => l === links[0]) && !results.some((r) => r.id && links[0].includes(encodeURIComponent(r.id)))) return links[0];
  const patterns = results.map((r) => (r.id ? r.link.replace(encodeURIComponent(r.id), '{id}') : r.link));
  return patterns.every((p) => p === patterns[0] && p.includes('{id}')) ? patterns[0] : null;
}

export function resultLine(r, plan, { source = '', showLink = false } = {}) {
  return [
    `${source ? `[${source}] ` : ''}${r.date ?? 'no date'}`,
    r.type,
    cut(r.title, TITLE),
    r.amount,
    r.text && r.text !== r.title ? snippet(r.text, plan.terms, SNIPPET) : null,
    r.id && (r.id !== r.title || r.title.length > TITLE) ? `id=${r.id}` : null,
    showLink && r.link ? r.link : null,
  ]
    .filter(Boolean)
    .join(' | ');
}

const filtersOf = (plan) =>
  [
    plan.sources.length ? `source:${plan.sources.join(',')}` : '',
    plan.types.length ? `type:${plan.types.join(',')}` : '',
    plan.after ? `after:${plan.after}` : '',
    plan.before ? `before:${plan.before}` : '',
  ].filter(Boolean);

export function formatSearch({ plan, sources, unknown, available, ms }, perSource = DEFAULT_PER_SOURCE) {
  const answered = sources.filter((s) => s.status === 'ok' || s.status === 'partial');
  const hits = answered.filter((s) => s.results.length);
  const lines = [
    `"${plan.text}"${filtersOf(plan).map((f) => ` ${f}`).join('')}: ${hits.reduce((n, s) => n + s.total, 0)} results in ${hits.length} of ${sources.length} sources, ${seconds(ms)}`,
  ];
  for (const e of plan.errors) lines.push(`Ignored filter: ${e}`);
  if (unknown.length) lines.push(`Unknown source: ${unknown.join(', ')}. Sources: ${available.join(', ')}`);

  const failed = sources.filter((s) => ['unreachable', 'unauthorized', 'error', 'skipped'].includes(s.status));
  if (failed.length) lines.push(`NOT SEARCHED, results are incomplete: ${failed.map((s) => `${s.sub}: ${s.status} (${s.reason})`).join('; ')}`);

  const pinned = hits.flatMap((s) => s.results.filter((r) => r.exact).slice(0, perSource).map((r) => ({ s, r })));
  if (pinned.length) {
    lines.push('', '## Exact identifier matches');
    for (const { s, r } of pinned) lines.push(resultLine(r, plan, { source: s.sub, showLink: true }));
  }

  for (const s of hits) {
    const rest = s.results.filter((r) => !pinned.some((p) => p.r === r));
    const shown = rest.slice(0, perSource);
    if (!shown.length) continue;
    const pattern = linkPattern(shown);
    const notes = [
      s.name.toLowerCase() === s.sub ? '' : s.name,
      pattern ? `link ${pattern}` : shown.some((r) => r.link) ? '' : 'no page to link to',
      s.detail ? `open with its ${s.detail} tool` : '',
      s.status === 'partial' ? `PARTIAL: ${s.reason}` : '',
      s.undated ? `${s.undated} undated left out` : '',
    ].filter(Boolean);
    lines.push('', `## ${s.sub}${notes.length ? ` (${notes.join('; ')})` : ''}`);
    for (const r of shown) lines.push(resultLine(r, plan, { showLink: !pattern }));
    const more = rest.length - shown.length;
    if (more > 0) lines.push(`+ ${more}${s.capped ? ' or more' : ''} more in ${s.sub}`);
  }

  const list = (status) => sources.filter((s) => s.status === status).map((s) => s.sub).join(', ');
  const empty = answered.filter((s) => !s.results.length);
  const tail = [
    empty.length && `No match: ${empty.map((s) => `${s.sub}${s.status === 'partial' ? ` (PARTIAL: ${s.reason})` : ''}${s.undated ? ` (${s.undated} undated left out)` : ''}`).join(', ')}`,
    list('filtered') && `Nothing of that type: ${list('filtered')}`,
    list('no_token') && `Not connected (no token): ${list('no_token')}`,
    list('no_search_tool') && `No search tool: ${list('no_search_tool')}`,
  ].filter(Boolean);
  if (tail.length) lines.push('', ...tail);
  return lines.join('\n');
}

export const formatSources = (rows) =>
  rows
    .map((r) =>
      [r.sub, r.name, r.status, r.adapter ? `adapter ${r.adapter}` : r.reason, r.types?.length ? `types ${r.types.join(',')}` : '', r.ms != null ? `${r.ms} ms` : ''].filter(Boolean).join(' | '),
    )
    .join('\n');
