(() => {
  const searchInput = document.getElementById('search');
  const clearBtn = document.getElementById('search-clear');
  const filterBtns = [...document.querySelectorAll('.chip[data-filter]')];
  const cards = [...document.querySelectorAll('.card[data-search]')];
  const sections = [...document.querySelectorAll('section[data-section]')];
  const emptyEl = document.getElementById('no-results');
  const resetBtn = document.getElementById('reset-filters');

  let activeFilter = 'all';

  function applyFilters() {
    const query = (searchInput?.value ?? '').trim().toLowerCase();
    if (clearBtn) clearBtn.hidden = query.length === 0;

    let visibleTotal = 0;
    for (const card of cards) {
      const text = card.dataset.search || '';
      const hasMcp = card.dataset.mcp === 'true';
      const llms = (card.dataset.llms || '').split('|').filter(Boolean);

      const matchesFilter =
        activeFilter === 'all' ||
        (activeFilter === 'down' && card.dataset.health === 'down') ||
        (activeFilter === 'mcp' && hasMcp) ||
        llms.includes(activeFilter);

      const matchesQuery = !query || text.includes(query);
      const show = matchesFilter && matchesQuery;
      card.hidden = !show;
      if (show) visibleTotal++;
    }

    for (const section of sections) {
      const count = section.querySelectorAll('.card:not([hidden])').length;
      section.hidden = count === 0;
      const badge = section.querySelector('.section-count');
      if (badge) badge.textContent = String(count);
    }

    if (emptyEl) emptyEl.hidden = visibleTotal > 0 || cards.length === 0;
  }

  function setFilter(value) {
    activeFilter = value;
    for (const btn of filterBtns) {
      const isSelected = btn.dataset.filter === value;
      btn.classList.toggle('is-active', isSelected);
      btn.setAttribute('aria-pressed', String(isSelected));
    }
    applyFilters();
  }

  if (searchInput) {
    searchInput.addEventListener('input', applyFilters);
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (searchInput.value) {
          searchInput.value = '';
          applyFilters();
        } else {
          searchInput.blur();
        }
      } else if (e.key === 'Enter') {
        const visibleLinks = [...document.querySelectorAll('.card:not([hidden]) a.card-link')];
        if (visibleLinks.length === 1) {
          window.location.href = visibleLinks[0].href;
        }
      }
    });
  }

  if (clearBtn && searchInput) {
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      searchInput.focus();
      applyFilters();
    });
  }

  for (const btn of filterBtns) {
    btn.addEventListener('click', () => setFilter(btn.dataset.filter || 'all'));
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      setFilter('all');
      searchInput?.focus();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
    if (!searchInput) return;
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  });

  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Fall back to execCommand below when Clipboard API is denied or unavailable.
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.readOnly = true;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    ta.remove();
    if (!copied) throw new Error('Copy failed');
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.copy-btn[data-copy]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const url = btn.dataset.copy;
    if (!url) return;
    try {
      await copyText(url);
      const label = btn.querySelector('.copy-label');
      if (label && !btn.dataset.origLabel) btn.dataset.origLabel = label.textContent ?? '';
      btn.classList.add('is-copied');
      if (label) label.textContent = 'Copied';
      clearTimeout(Number(btn.dataset.timerId || 0));
      const timerId = setTimeout(() => {
        btn.classList.remove('is-copied');
        if (label) label.textContent = btn.dataset.origLabel || 'Copy';
      }, 1800);
      btn.dataset.timerId = String(timerId);
    } catch {
      // Fallback: if clipboard is denied, let the user select the address manually.
    }
  });

  let activeEditCard = null;

  function closeRename(card, restoreFocus = false) {
    if (!card) return;
    card.classList.remove('is-editing');
    card.querySelector('.rename-form')?.remove();
    if (activeEditCard === card) activeEditCard = null;
    if (restoreFocus) card.querySelector('.edit-btn')?.focus();
  }

  function updateCardName(card, name, isCustom) {
    const nameEl = card.querySelector('.name');
    if (nameEl) nameEl.textContent = name;
    card.dataset.custom = isCustom ? 'true' : 'false';

    const host = card.dataset.host || '';
    const sub = card.dataset.sub || '';
    const hasMcp = card.dataset.mcp === 'true';
    const llmLabels = [...card.querySelectorAll('.badge-llm')].map((el) => el.textContent || '');
    card.dataset.search = [name, sub, host, hasMcp ? 'mcp' : '', ...llmLabels].join(' ').toLowerCase();

    const editBtn = card.querySelector('.edit-btn');
    if (editBtn) {
      editBtn.title = `Rename ${name}`;
      editBtn.setAttribute('aria-label', `Rename ${name}`);
    }
    const copyBtn = card.querySelector('.copy-btn');
    if (copyBtn) copyBtn.setAttribute('aria-label', `Copy MCP URL for ${name}`);

    applyFilters();
  }

  async function saveRename(card, rawValue, form, errorEl) {
    const host = card.dataset.host || '';
    const defaultName = card.dataset.defaultName || '';
    const cleaned = rawValue.replace(/\s+/g, ' ').trim();
    const toSave = cleaned === defaultName ? '' : cleaned;

    const controls = [...form.querySelectorAll('input, button')];
    for (const el of controls) el.disabled = true;
    errorEl.hidden = true;
    errorEl.textContent = '';

    try {
      const res = await fetch('/api/names', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ host, name: toSave }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Save failed (HTTP ${res.status})`);

      const finalName = data.name || defaultName;
      updateCardName(card, finalName, Boolean(data.name));
      if (form.isConnected) closeRename(card, activeEditCard === card);
    } catch (err) {
      if (!form.isConnected) return;
      errorEl.textContent = err.message || 'Could not save name.';
      errorEl.hidden = false;
      for (const el of controls) el.disabled = false;
      form.querySelector('.rename-input')?.focus();
    }
  }

  function openRename(card) {
    if (activeEditCard && activeEditCard !== card) closeRename(activeEditCard);
    if (card.classList.contains('is-editing')) return;

    const currentName = card.querySelector('.name')?.textContent || '';
    const defaultName = card.dataset.defaultName || currentName;
    const isCustom = card.dataset.custom === 'true';

    const form = document.createElement('form');
    form.className = 'rename-form';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'rename-input';
    input.maxLength = 60;
    input.value = currentName;
    input.placeholder = defaultName;
    input.setAttribute('aria-label', 'Entry name');

    const actions = document.createElement('div');
    actions.className = 'rename-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'rename-btn rename-save';
    saveBtn.textContent = 'Save';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'rename-btn rename-cancel';
    cancelBtn.textContent = 'Cancel';

    actions.append(saveBtn, cancelBtn);

    const errorEl = document.createElement('p');
    errorEl.className = 'rename-error';
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;

    if (isCustom) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'rename-btn rename-reset';
      resetBtn.textContent = 'Reset';
      resetBtn.title = `Reset to "${defaultName}"`;
      resetBtn.addEventListener('click', () => saveRename(card, '', form, errorEl));
      actions.append(resetBtn);
    }

    form.append(input, actions, errorEl);

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      saveRename(card, input.value, form, errorEl);
    });
    cancelBtn.addEventListener('click', () => closeRename(card, true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRename(card, true);
      }
    });

    card.classList.add('is-editing');
    const anchor = card.querySelector('.card-header, .card-top');
    if (anchor) anchor.insertAdjacentElement('afterend', form);
    else card.prepend(form);

    activeEditCard = card;
    input.focus();
    input.select();
  }

  document.addEventListener('click', (e) => {
    const editBtn = e.target.closest('.edit-btn');
    if (!editBtn) return;
    e.preventDefault();
    e.stopPropagation();
    const card = editBtn.closest('.card');
    if (card) openRename(card);
  });

  function statusLabel(kind, result) {
    if (!result) return `${kind} status unavailable`;
    const detail = result.detail ? ` (${result.detail})` : '';
    if (result.status === 'up') return `${kind} up${detail}`;
    if (result.status === 'down') return `${kind} down${detail}`;
    if (result.status === 'access') return `${kind} behind Cloudflare Access (not checked)`;
    return `${kind} status unknown`;
  }

  function applyHealthDot(dot, state, label) {
    if (!dot) return;
    dot.dataset.state = state;
    dot.title = label;
    dot.setAttribute('aria-label', label);
  }

  async function runHealthChecks() {
    if (!cards.length) return;
    const targets = cards
      .map((card) => ({
        host: card.dataset.host || '',
        dashboard: card.dataset.mcpOnly !== 'true',
        mcp: card.dataset.mcp === 'true',
      }))
      .filter((t) => t.host);
    if (!targets.length) return;

    try {
      const res = await fetch('/api/health', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ targets }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.results) throw new Error('Health check failed');

      let downCount = 0;
      let checkedUp = 0;
      for (const card of cards) {
        const host = card.dataset.host || '';
        if (!host) continue;
        const info = data.results[host];
        const isMcpOnly = card.dataset.mcpOnly === 'true';
        const cardDot = card.querySelector('.card-health');
        const mcpBadge = card.querySelector('.badge-mcp');
        const mcpDot = card.querySelector('.mcp-dot');

        const primary = isMcpOnly ? info?.mcp : info?.dashboard;
        const primaryKind = isMcpOnly ? 'MCP' : 'Dashboard';
        const primaryState = primary?.status || 'access';
        applyHealthDot(cardDot, primaryState, statusLabel(primaryKind, primary));

        if (!isMcpOnly && mcpDot) {
          const mcpState = info?.mcp?.status || 'access';
          const mcpLabel = statusLabel('MCP', info?.mcp);
          applyHealthDot(mcpDot, mcpState, mcpLabel);
          if (mcpBadge) {
            mcpBadge.dataset.mcpHealth = mcpState;
            mcpBadge.title = mcpLabel;
          }
        }

        const isDown = info?.dashboard?.status === 'down' || info?.mcp?.status === 'down';
        const isUp = info?.dashboard?.status === 'up' || info?.mcp?.status === 'up';
        card.dataset.health = isDown ? 'down' : isUp ? 'up' : 'access';
        if (isDown) downCount++;
        else if (isUp) checkedUp++;
      }

      const downChip = document.querySelector('.chip-down[data-filter="down"]');
      if (downChip) {
        downChip.hidden = downCount === 0;
        downChip.textContent = `Down (${downCount})`;
        if (downCount === 0 && activeFilter === 'down') setFilter('all');
      }

      const summaryEl = document.querySelector('.summary');
      if (summaryEl) {
        summaryEl.querySelector('.summary-health')?.remove();
        const span = document.createElement('span');
        span.className = downCount > 0 ? 'summary-health summary-down' : 'summary-health';
        if (downCount > 0) {
          span.textContent = ` · ${downCount} down`;
        } else if (checkedUp > 0) {
          span.textContent = ` · ${checkedUp} up`;
        }
        if (span.textContent) summaryEl.append(span);
      }

      applyFilters();
    } catch {
      for (const card of cards) {
        applyHealthDot(card.querySelector('.card-health'), 'access', 'Health check unavailable');
        const mcpDot = card.querySelector('.mcp-dot');
        if (mcpDot) applyHealthDot(mcpDot, 'access', 'MCP health check unavailable');
        const mcpBadge = card.querySelector('.badge-mcp');
        if (mcpBadge && mcpDot) mcpBadge.title = 'MCP health check unavailable';
      }
    }
  }

  if (searchInput?.value) applyFilters();
  window.addEventListener('pageshow', () => {
    if (searchInput?.value) applyFilters();
  });

  runHealthChecks();
})();
