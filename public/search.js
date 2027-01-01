(() => {
  const $ = (id) => document.getElementById(id);
  const out = $('results');
  const SHOWN = 6;
  let latest = 0;

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c != null && c !== ''));
    return node;
  }

  async function post(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Failed (HTTP ${res.status})`);
    return data;
  }

  function item(r, source) {
    const title = r.link && /^https:\/\//.test(r.link) ? el('a', { href: r.link, target: '_blank', rel: 'noopener noreferrer', textContent: r.title }) : el('strong', { textContent: r.title });
    const text = r.text.length > 240 ? `${r.text.slice(0, 240)}…` : r.text;
    return el(
      'li',
      {},
      title,
      r.amount ? ` ${r.amount}` : '',
      el('div', { className: 'meta', textContent: [source, r.date || 'no date', r.type, r.exact ? 'exact match' : '', r.id && `id ${r.id}`].filter(Boolean).join(' · ') }),
      text && text !== r.title ? el('div', { className: 'note', textContent: text }) : '',
    );
  }

  const failedStatuses = ['unreachable', 'unauthorized', 'error', 'skipped'];

  function render({ plan, sources, unknown, ms }) {
    out.replaceChildren();
    const hits = sources.filter((s) => s.results.length);
    out.append(el('p', { className: 'note', textContent: `${hits.reduce((n, s) => n + s.total, 0)} results in ${hits.length} of ${sources.length} sources, ${(ms / 1000).toFixed(1)}s` }));
    for (const e of plan.errors) out.append(el('p', { className: 'note', textContent: `Ignored filter: ${e}` }));
    if (unknown.length) out.append(el('p', { className: 'note', textContent: `Unknown source: ${unknown.join(', ')}` }));
    const failed = sources.filter((s) => failedStatuses.includes(s.status) || s.status === 'partial');
    if (failed.length) {
      out.append(
        el('div', { className: 'failed', role: 'status' }, el('p', { textContent: 'These results are incomplete:' }), ...failed.map((s) => el('p', { textContent: `${s.name}: ${s.status}, ${s.reason}` }))),
      );
    }
    for (const s of hits) {
      const list = el('ul', {}, ...s.results.slice(0, SHOWN).map((r) => item(r, s.name)));
      const group = el('section', { className: 'group' }, el('h2', { textContent: `${s.name} (${s.total}${s.capped ? '+' : ''})` }), list);
      const more = s.results.slice(SHOWN);
      if (more.length) group.append(el('details', {}, el('summary', { textContent: `${more.length} more` }), el('ul', {}, ...more.map((r) => item(r, s.name)))));
      if (s.undated) group.append(el('p', { className: 'note', textContent: `${s.undated} without a date left out` }));
      out.append(group);
    }
    const names = (status) => sources.filter((s) => s.status === status).map((s) => s.name).join(', ');
    const empty = sources.filter((s) => s.status === 'ok' && !s.results.length).map((s) => s.name).join(', ');
    for (const [label, value] of [['No match', empty], ['Nothing of that type', names('filtered')], ['Not connected (no token)', names('no_token')], ['No search tool', names('no_search_tool')]]) {
      if (value) out.append(el('p', { className: 'note', textContent: `${label}: ${value}` }));
    }
  }

  $('q-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = $('q').value.trim();
    if (!query) return;
    const run = ++latest;
    out.replaceChildren(el('p', { className: 'note', textContent: 'Searching…' }));
    try {
      const data = await post('/api/search', { query });
      if (run === latest) render(data);
    } catch (err) {
      if (run === latest) out.replaceChildren(el('div', { className: 'failed', role: 'alert' }, el('p', { textContent: err.message })));
    }
  });

  async function loadSources(refresh) {
    const note = $('sources-note');
    $('recheck').disabled = true;
    note.textContent = refresh ? 'Checking every source…' : 'Loading…';
    try {
      const { sources } = await post('/api/sources', { refresh });
      $('sources').replaceChildren(
        ...sources.map((s) =>
          el(
            'tr',
            {},
            el('td', { textContent: s.name }, el('div', { className: 'meta', textContent: s.sub })),
            el('td', { textContent: { ok: 'Searchable', no_token: 'No token', no_search_tool: 'No search tool' }[s.status] || s.status, className: s.status === 'ok' ? 's-ok' : 's-bad' }),
            el('td', { textContent: s.health }),
            el('td', { textContent: s.ms == null ? '' : `${s.ms} ms` }),
            el('td', { textContent: s.adapter ? `${s.adapter}: ${s.tools.join(', ')}` : s.status === 'no_token' ? `Add secret ${s.secret}` : s.reason }),
          ),
        ),
      );
      document.querySelector('table').hidden = false;
      note.textContent = `${sources.filter((s) => s.status === 'ok').length} of ${sources.length} searchable`;
    } catch (err) {
      note.textContent = err.message;
    }
    $('recheck').disabled = false;
  }
  $('recheck').addEventListener('click', () => loadSources(true));
  loadSources(false);
})();
