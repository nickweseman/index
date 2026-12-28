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
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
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
      const prev = label?.textContent ?? '';
      btn.classList.add('is-copied');
      if (label) label.textContent = 'Copied';
      clearTimeout(Number(btn.dataset.timerId || 0));
      const timerId = setTimeout(() => {
        btn.classList.remove('is-copied');
        if (label) label.textContent = prev || 'Copy';
      }, 1800);
      btn.dataset.timerId = String(timerId);
    } catch {
      // Fallback: if clipboard is denied, let the user select the address manually.
    }
  });
})();
