// Turns any MCP tool answer into plain records, then matches and ranks them. Pure functions.
import { stem } from './query.js';

const WRAPPER_RE = /<(untrusted_[a-z_]+)>\s*([\s\S]*?)\s*<\/\1>/g;
const TAG_RE = /<\/?untrusted_[a-z_]+>/g;

export class SourceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseText(text) {
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      return unwrap(JSON.parse(trimmed));
    } catch {
      return text;
    }
  }
  const wrapped = [...trimmed.matchAll(WRAPPER_RE)].map((m) => m[2]);
  if (!wrapped.length) return text;
  const inner = wrapped.map((w) => (w === trimmed ? w : parseText(w)));
  if (inner.length === 1) return inner[0];
  return inner.every((v) => typeof v === 'object') ? inner.flat() : text;
}

/** FastMCP puts the answer in { result: "<json>" }. */
function unwrap(value) {
  if (typeof value === 'string') return parseText(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === 'result') return unwrap(value.result);
  }
  return value;
}

export function payloadOf(result) {
  const texts = (result?.content ?? []).filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text);
  if (result?.isError) {
    const why = (texts[0] ?? 'no reason given').replace(TAG_RE, '').replace(/\s+/g, ' ').trim().slice(0, 120);
    throw new SourceError('error', `its tool failed: ${why}`);
  }
  if (result?.structuredContent != null) return unwrap(result.structuredContent);
  if (texts.length > 1) {
    const parts = texts.map(parseText);
    return parts.every((p) => p && typeof p === 'object') ? parts.flat() : texts.join('\n');
  }
  return texts.length ? parseText(texts[0]) : [];
}

const isRow = (v) => v && typeof v === 'object' && !Array.isArray(v);

function findRows(value, depth = 0) {
  if (Array.isArray(value)) return value.length === 0 || value.some(isRow) ? value : null;
  if (!isRow(value) || depth > 2) return null;
  const lists = Object.values(value).map((v) => findRows(v, depth + 1)).filter(Boolean);
  return lists.find((l) => l.length) ?? lists[0] ?? null;
}

function parseLines(text, { from = '', until, line, split = '\n' }) {
  const start = text.indexOf(from);
  if (start < 0) return [];
  const rest = text.slice(start + from.length).replace(/\r/g, '');
  const end = until ? rest.indexOf(until) : -1;
  return (end < 0 ? rest : rest.slice(0, end))
    .split(split)
    .map((l) => line.exec(l.trim())?.groups)
    .filter(Boolean)
    .map((g) => ({ ...g }));
}

/** The rows of an answer. An answer that cannot be read is an error, never "no results". */
export function rowsOf(payload, call) {
  if (typeof payload === 'string') {
    if (call.parse) return parseLines(payload, call.parse);
    if (!payload.trim() || /^\W*(no|none|nothing|0)\b/i.test(payload)) return [];
    throw new SourceError('error', 'it answered in a format this adapter cannot read');
  }
  if (Array.isArray(call.items)) {
    const lists = call.items.map((key) => payload?.[key]).filter(Array.isArray);
    if (lists.length) return lists.flat().filter(isRow);
  } else if (call.items === '*') {
    const rows = findRows(payload);
    if (rows) return rows.filter(isRow);
  } else {
    for (const path of (call.items ?? '').split('|')) {
      const rows = path ? payload?.[path] : payload;
      if (Array.isArray(rows)) return rows.filter(isRow);
    }
  }
  throw new SourceError('error', 'it answered in a format this adapter cannot read');
}

function walk(value, parts) {
  if (value == null) return [];
  if (!parts.length) return typeof value === 'object' ? [] : [String(value)];
  const [head, ...rest] = parts;
  if (!head.endsWith('[]')) return walk(value[head], rest);
  const list = value[head.slice(0, -2)];
  return Array.isArray(list) ? list.flatMap((v) => walk(v, rest)) : [];
}

const clean = (s) => s.replace(TAG_RE, ' ').replace(/\s+/g, ' ').trim();

export function readPath(row, root, spec) {
  if (!spec) return '';
  const labelled = /^([A-Z][^:]*): (.+)$/.exec(spec);
  for (const path of (labelled ? labelled[2] : spec).split('|')) {
    const fromRoot = path.startsWith('^');
    const found = [...new Set(walk(fromRoot ? root : row, (fromRoot ? path.slice(1) : path).split('.')))];
    const text = clean(found.join(', '));
    if (text) return labelled ? `${labelled[1]}: ${text}` : text;
  }
  return '';
}

export function toDate(value, timeZone = 'America/Chicago') {
  const text = String(value ?? '').trim();
  const day = /^(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  // A date, or a local time without a zone, is already the right day.
  if (day && !/(Z|[+-]\d{2}:?\d{2})$/.test(text.slice(10))) return day;
  const ms = Date.parse(text);
  if (!text || Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
}

const money = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;

export function toRecord(row, root, call, timeZone) {
  const { map } = call;
  const type = call.types?.includes(row[call.typeFrom]) ? row[call.typeFrom] : call.type;
  const number = (spec) => {
    const text = readPath(row, root, spec);
    return text && Number.isFinite(Number(text)) ? Number(text) : null;
  };
  const cents = map.cents ? number(map.cents) : null;
  const amount = cents != null ? cents / 100 : map.amount ? number(map.amount) : null;
  const id = readPath(row, root, map.id);
  return {
    type,
    id,
    title: readPath(row, root, map.title) || id || '(untitled)',
    date: map.date ? toDate(readPath(row, root, map.date), timeZone) : null,
    amount: amount == null ? null : money(amount),
    context: readPath(row, root, map.context),
    text: [...new Set([...(map.text ?? []).map((spec) => readPath(row, root, spec)), call.note].filter(Boolean))].join(' · '),
    link: httpsLink(row, call.linkField) ?? linkFor(call.links?.[type] ?? call.link, row),
  };
}

/** A page address the source gives itself. Only https, so a result can never carry a script link. */
function httpsLink(row, field) {
  const url = field ? row[field] : null;
  return typeof url === 'string' && /^https:\/\/\S+$/.test(url) ? url : null;
}

function linkFor(template, row) {
  if (!template) return null;
  let missing = false;
  const link = template.replace(/\{(\w+)\}/g, (_, key) => {
    if (row[key] == null || row[key] === '') missing = true;
    return encodeURIComponent(String(row[key] ?? ''));
  });
  return missing ? '/' : link;
}

const wordsOf = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 2 for a whole word, 1 for the start of a word or a part of a longer one, 0 for none. */
function strength(term, words, text) {
  if (!text) return 0;
  const root = stem(term);
  if (words.some((w) => w === term || stem(w) === root)) return 2;
  return root.length >= 3 && text.toLowerCase().includes(root) ? 1 : 0;
}

/** Adds { score, exact, matched } to a record. `words` are the kind-of-record words of its adapter and call. */
export function rank(record, plan, words = '') {
  const title = wordsOf(record.title);
  const context = wordsOf(record.context ?? '');
  const text = wordsOf(record.text);
  const kind = new Set(wordsOf(words).map(stem));
  let score = 0;
  let matched = 0;
  let kindHits = 0;
  for (const term of plan.terms) {
    const s = Math.max(3 * strength(term, title, record.title), 2 * strength(term, context, record.context), strength(term, text, record.text));
    if (s) {
      matched += 1;
      score += s;
    } else if (kind.has(stem(term))) {
      kindHits += 1;
    }
  }
  const all = `${record.id} ${record.title} ${record.context} ${record.text}`;
  const exact = plan.identifiers.some((t) => new RegExp(`(^|[^a-z0-9])${escapeRe(t)}($|[^a-z0-9])`, 'i').test(all));
  const coverage = plan.terms.length ? (matched + kindHits / 2) / plan.terms.length : 1;
  return { ...record, matched, exact, score: (score + kindHits) * coverage };
}

/** Exact identifiers first, then score, then newest. */
export const byRank = (a, b) =>
  Number(b.exact) - Number(a.exact) || b.score - a.score || (b.date ?? '').localeCompare(a.date ?? '') || a.title.localeCompare(b.title);

/** A short piece of the text, around the first match when it does not fit. */
export function snippet(text, terms, max) {
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  const hits = terms.map((t) => lower.indexOf(stem(t))).filter((i) => i >= 0);
  const first = hits.length ? Math.min(...hits) : 0;
  const start = first > max * 0.6 ? text.indexOf(' ', first - Math.floor(max / 3)) + 1 : 0;
  return `${start > 0 ? '…' : ''}${text.slice(start, start + max).trim()}${start + max < text.length ? '…' : ''}`;
}
