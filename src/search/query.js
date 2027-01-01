// Turns a query into terms, exact identifiers and filters. No network, no AI.

export const MAX_QUERY_LENGTH = 300;
const MAX_TERMS = 8;

const STOPWORDS = new Set(
  ('a an and any are as at be been but by can could did do does for from had has have how i if in into is it its me my of on ' +
    'or our please show so tell that the their them then there these they this those to us was we were what when where which ' +
    'who why will with would you your find search give about ever get got').split(' '),
);

/** Words that describe a kind of record. They rank results, but are too broad to send to a big source on their own. */
const GENERIC = new Set(
  ('account amount bill billing bought buy charge charged cost date document email expire file history item last latest list ' +
    'mail message much number order paid pay payment price purchase receipt recent record service spend spent task total ' +
    'transaction year month week').split(' '),
);

export function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export const isGeneric = (term) => GENERIC.has(term) || GENERIC.has(stem(term));

/** YYYY, YYYY-MM or YYYY-MM-DD -> the first day it covers. */
export function parseDate(value) {
  const m = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const month = Number(m[2] ?? 1);
  const day = Number(m[3] ?? 1);
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(Number(m[1]), month, 0)).getUTCDate()) return null;
  return `${m[1]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Serial numbers, last-4, confirmation codes: 4+ characters with a digit, but not a year, a date or something like "5w-30". */
export function isIdentifier(token) {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(token)) return false;
  const compact = token.replace(/-/g, '');
  if (compact.length < 4 || !/\d/.test(compact)) return false;
  if (/^(19|20)\d{2}$/.test(compact) || (token.includes('-') && parseDate(token))) return false;
  return /^\d+$/.test(compact) || compact.length >= 6;
}

export function termsOf(text) {
  const tokens = text
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .split(/[^\p{L}\p{N}-]+/u)
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
  const unique = [...new Set(tokens)];
  const useful = unique.filter((t) => !STOPWORDS.has(t) && (t.length > 1 || /\d/.test(t)));
  const terms = (useful.length ? useful : unique).slice(0, MAX_TERMS);
  return { terms, identifiers: terms.filter(isIdentifier).slice(0, 4) };
}

const FILTER_RE = /(^|\s)(source|after|before|type):("[^"]*"|\S*)/gi;
const listOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);

/** Filters may be typed in the query or passed as parameters. A parameter wins over the same filter in the text. */
export function buildPlan({ query, sources, types, after, before } = {}) {
  const typed = { source: [], type: [], after: null, before: null };
  const errors = [];
  const setDate = (key, value) => {
    const date = parseDate(value);
    if (date) typed[key] = date;
    else errors.push(`${key}: "${value}" is not a date (use YYYY, YYYY-MM or YYYY-MM-DD)`);
  };
  const text = String(query ?? '')
    .slice(0, MAX_QUERY_LENGTH)
    .replace(FILTER_RE, (_, lead, rawKey, rawValue) => {
      const key = rawKey.toLowerCase();
      const value = rawValue.replace(/"/g, '');
      if (key === 'after' || key === 'before') setDate(key, value);
      else typed[key].push(...listOf(value));
      return lead;
    })
    .replace(/\s+/g, ' ')
    .trim();
  if (after) setDate('after', after);
  if (before) setDate('before', before);
  const pick = (param, fromText) => [...new Set(listOf(param).length ? listOf(param) : fromText)];
  return {
    text,
    ...termsOf(text),
    sources: pick(sources, typed.source),
    types: pick(types, typed.type),
    after: typed.after, // inclusive
    before: typed.before, // exclusive
    errors,
  };
}

/** What to send to a source that matches one substring per call: identifiers first, then the most specific words. */
export function queriesFor({ terms, identifiers }, max = 3) {
  const specific = terms.filter((t) => !isGeneric(t) && !identifiers.includes(t));
  const ordered = [...identifiers, ...specific];
  return (ordered.length ? ordered : terms).slice(0, max);
}
