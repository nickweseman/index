import { LLM_DAYS } from './llms.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const ICONS = {
  brand:
    '<svg class="brand-icon" viewBox="0 0 32 32" aria-hidden="true">' +
    '<rect width="32" height="32" rx="8" fill="currentColor"/>' +
    '<rect x="6.5" y="6.5" width="8" height="8" rx="2" fill="#fff"/>' +
    '<rect x="17.5" y="6.5" width="8" height="8" rx="2" fill="#fff" fill-opacity=".72"/>' +
    '<rect x="6.5" y="17.5" width="8" height="8" rx="2" fill="#fff" fill-opacity=".72"/>' +
    '<rect x="17.5" y="17.5" width="8" height="8" rx="2" fill="#fff" fill-opacity=".45"/>' +
    '</svg>',
  search:
    '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="9" cy="9" r="5.5"/><path d="M13.2 13.2L17 17"/></svg>',
  refresh:
    '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M16.2 10a6.2 6.2 0 1 1-1.6-4.2"/><path d="M16.5 3.8v3.4h-3.4"/></svg>',
  arrow:
    '<svg class="ico arrow" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 14L14 6"/><path d="M7.5 6H14v6.5"/></svg>',
  copy:
    '<svg class="ico ico-copy" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="7" y="7" width="9" height="9" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/></svg>',
  check:
    '<svg class="ico ico-check" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>',
  alert:
    '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10 3.2L17.6 16a1.1 1.1 0 0 1-.95 1.65H3.35A1.1 1.1 0 0 1 2.4 16L10 3.2z"/>' +
    '<path d="M10 8v3.7"/><circle cx="10" cy="14.3" r=".7" fill="currentColor" stroke="none"/></svg>',
  edit:
    '<svg class="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M13.8 3.6a1.9 1.9 0 0 1 2.7 2.7L7.2 15.6l-3.7 1 1-3.7 9.3-9.3z"/></svg>',
};

const CSS = `
:root{
  color-scheme:light dark;
  --bg:#f6f7f9;
  --surface:#ffffff;
  --surface-hover:#fafbfc;
  --subtle:#eef1f5;
  --border:#e2e6ec;
  --border-strong:#c5cdd8;
  --ink:#0f172a;
  --muted:#5b6574;
  --accent:#2563eb;
  --accent-hover:#1d4ed8;
  --btn-bg:#2563eb;
  --btn-hover:#1d4ed8;
  --accent-soft:rgba(37,99,235,.09);
  --accent-bd:rgba(37,99,235,.24);
  --mcp-bg:rgba(79,70,229,.09);
  --mcp-fg:#4338ca;
  --mcp-bd:rgba(79,70,229,.22);
  --claude-bg:rgba(217,119,6,.10);
  --claude-fg:#b45309;
  --claude-bd:rgba(217,119,6,.24);
  --gemini-bg:rgba(37,99,235,.10);
  --gemini-fg:#1d4ed8;
  --gemini-bd:rgba(37,99,235,.24);
  --muse-bg:rgba(5,150,105,.10);
  --muse-fg:#047857;
  --muse-bd:rgba(5,150,105,.24);
  --ok-bg:rgba(5,150,105,.12);
  --ok-fg:#047857;
  --ok-bd:rgba(5,150,105,.28);
  --health-up:#10b981;
  --health-down:#ef4444;
  --health-access:#94a3b8;
  --health-pending:#cbd5e1;
  --down-bg:rgba(239,68,68,.09);
  --down-fg:#b91c1c;
  --down-bd:rgba(239,68,68,.28);
  --warn-bg:#fffbeb;
  --warn-fg:#92400e;
  --warn-bd:#fde68a;
  --err-bg:#fef2f2;
  --err-fg:#991b1b;
  --err-bd:#fecaca;
  --shadow:0 1px 2px rgba(15,23,42,.04);
  --shadow-hover:0 8px 20px -8px rgba(15,23,42,.14),0 2px 4px rgba(15,23,42,.05);
  --radius:14px;
  --font-sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --font-mono:ui-monospace,"Cascadia Code","SF Mono",Consolas,Menlo,monospace;
}
@media(prefers-color-scheme:dark){
  :root{
    --bg:#0c0f14;
    --surface:#141921;
    --surface-hover:#1a212c;
    --subtle:#1c2432;
    --border:#252e3d;
    --border-strong:#3a485f;
    --ink:#f1f5f9;
    --muted:#94a3b8;
    --accent:#60a5fa;
    --accent-hover:#93c5fd;
    --btn-bg:#2563eb;
    --btn-hover:#3b82f6;
    --accent-soft:rgba(96,165,250,.14);
    --accent-bd:rgba(96,165,250,.32);
    --mcp-bg:rgba(129,140,248,.14);
    --mcp-fg:#a5b4fc;
    --mcp-bd:rgba(129,140,248,.28);
    --claude-bg:rgba(251,191,36,.13);
    --claude-fg:#fcd34d;
    --claude-bd:rgba(251,191,36,.26);
    --gemini-bg:rgba(96,165,250,.14);
    --gemini-fg:#93c5fd;
    --gemini-bd:rgba(96,165,250,.28);
    --muse-bg:rgba(52,211,153,.13);
    --muse-fg:#6ee7b7;
    --muse-bd:rgba(52,211,153,.26);
    --ok-bg:rgba(52,211,153,.16);
    --ok-fg:#6ee7b7;
    --ok-bd:rgba(52,211,153,.32);
    --health-up:#34d399;
    --health-down:#f87171;
    --health-access:#64748b;
    --health-pending:#475569;
    --down-bg:rgba(248,113,113,.13);
    --down-fg:#fca5a5;
    --down-bd:rgba(248,113,113,.32);
    --warn-bg:rgba(245,158,11,.10);
    --warn-fg:#fcd34d;
    --warn-bd:rgba(245,158,11,.28);
    --err-bg:rgba(248,113,113,.10);
    --err-fg:#fca5a5;
    --err-bd:rgba(248,113,113,.28);
    --shadow:0 1px 2px rgba(0,0,0,.25);
    --shadow-hover:0 10px 24px -8px rgba(0,0,0,.55),0 2px 6px rgba(0,0,0,.3);
  }
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;
  min-height:100dvh;
  background:var(--bg);
  color:var(--ink);
  font:400 1rem/1.5 var(--font-sans);
  -webkit-font-smoothing:antialiased;
}
.shell{
  max-width:72rem;
  margin:0 auto;
  padding:clamp(1.25rem,3.5vw,2.75rem) clamp(1rem,3.5vw,2.25rem) 2.5rem;
  min-height:100dvh;
  display:flex;
  flex-direction:column;
}
main{flex:1}
.ico{width:1rem;height:1rem;flex:none;display:inline-block;vertical-align:middle}
.topbar{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:1rem;
  flex-wrap:wrap;
  margin-bottom:1.5rem;
}
.topnav{display:flex;flex-wrap:wrap;gap:.5rem}
.brand{display:flex;align-items:center;gap:.85rem;min-width:0}
.brand-icon{width:2.5rem;height:2.5rem;color:var(--accent);flex:none;filter:drop-shadow(0 2px 6px rgba(37,99,235,.22))}
h1{margin:0;font-size:clamp(1.5rem,3vw,1.875rem);font-weight:700;letter-spacing:-.025em;line-height:1.15}
.summary{margin:.15rem 0 0;color:var(--muted);font-size:.875rem;line-height:1.3}
.refresh{
  display:inline-flex;
  align-items:center;
  gap:.45rem;
  min-height:40px;
  padding:.5rem .9rem;
  border-radius:10px;
  border:1px solid var(--border);
  background:var(--surface);
  color:var(--ink);
  font:500 .875rem/1 var(--font-sans);
  text-decoration:none;
  box-shadow:var(--shadow);
  transition:border-color .15s,background .15s,transform .15s;
}
.refresh:hover{border-color:var(--border-strong);background:var(--surface-hover)}
.refresh:active{transform:scale(.98)}
.refresh:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.toolbar{
  display:flex;
  flex-wrap:wrap;
  align-items:center;
  gap:.75rem 1rem;
  margin-bottom:1.75rem;
}
.search-wrap{
  position:relative;
  flex:1 1 16rem;
  max-width:26rem;
  display:flex;
  align-items:center;
}
.search-wrap .ico{
  position:absolute;
  left:.85rem;
  color:var(--muted);
  pointer-events:none;
}
#search{
  width:100%;
  min-height:42px;
  padding:.55rem 2.75rem .55rem 2.45rem;
  border-radius:11px;
  border:1px solid var(--border);
  background:var(--surface);
  color:var(--ink);
  font:400 .9375rem/1.3 var(--font-sans);
  box-shadow:var(--shadow);
  appearance:none;
  transition:border-color .15s,box-shadow .15s;
}
#search::placeholder{color:var(--muted)}
#search::-webkit-search-cancel-button{display:none}
#search:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.kbd{
  position:absolute;
  right:.65rem;
  padding:.15rem .42rem;
  border-radius:6px;
  border:1px solid var(--border);
  background:var(--subtle);
  color:var(--muted);
  font:600 .75rem/1.2 var(--font-mono);
  pointer-events:none;
}
#search:focus ~ .kbd,#search:not(:placeholder-shown) ~ .kbd{display:none}
#search-clear{
  position:absolute;
  right:.35rem;
  width:32px;
  height:32px;
  border:0;
  border-radius:8px;
  background:transparent;
  color:var(--muted);
  font:500 1.1rem/1 var(--font-sans);
  cursor:pointer;
  display:grid;
  place-items:center;
}
#search-clear[hidden]{display:none}
#search-clear:hover{background:var(--subtle);color:var(--ink)}
.chips{display:flex;flex-wrap:wrap;gap:.45rem;align-items:center}
.chip{
  min-height:36px;
  padding:.4rem .8rem;
  border-radius:999px;
  border:1px solid var(--border);
  background:var(--surface);
  color:var(--muted);
  font:500 .8125rem/1 var(--font-sans);
  cursor:pointer;
  transition:border-color .15s,background .15s,color .15s;
}
.chip:hover{border-color:var(--border-strong);color:var(--ink)}
.chip.is-active{
  border-color:var(--accent-bd);
  background:var(--accent-soft);
  color:var(--accent);
  font-weight:600;
}
.chip-down{
  border-color:var(--down-bd);
  color:var(--down-fg);
}
.chip-down.is-active{
  border-color:var(--down-bd);
  background:var(--down-bg);
  color:var(--down-fg);
}
.chip[hidden]{display:none}
.chip:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.summary-down{color:var(--down-fg);font-weight:600}
.alerts{display:flex;flex-direction:column;gap:.65rem;margin-bottom:1.5rem}
.banner{
  display:flex;
  align-items:flex-start;
  gap:.65rem;
  padding:.8rem 1rem;
  border-radius:12px;
  border:1px solid var(--warn-bd);
  background:var(--warn-bg);
  color:var(--warn-fg);
  font-size:.9rem;
  line-height:1.45;
}
.banner .ico{margin-top:.15rem}
.section{margin-bottom:2.25rem}
.section[hidden]{display:none}
.section-head{
  display:flex;
  align-items:baseline;
  justify-content:space-between;
  gap:.75rem 1.25rem;
  flex-wrap:wrap;
  margin-bottom:.9rem;
}
.section-title{display:flex;align-items:center;gap:.55rem}
h2{
  margin:0;
  font-size:.8125rem;
  font-weight:700;
  letter-spacing:.06em;
  text-transform:uppercase;
  color:var(--muted);
}
.section-count{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  min-width:1.45rem;
  height:1.35rem;
  padding:0 .42rem;
  border-radius:999px;
  background:var(--subtle);
  color:var(--muted);
  font:600 .75rem/1 var(--font-sans);
}
.about{margin:0;color:var(--muted);font-size:.8125rem}
.grid{
  list-style:none;
  margin:0;
  padding:0;
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(min(100%,19.5rem),1fr));
  gap:.875rem;
}
.card{
  position:relative;
  display:flex;
  flex-direction:column;
  justify-content:space-between;
  gap:.85rem;
  padding:1.05rem 1.15rem;
  border-radius:var(--radius);
  border:1px solid var(--border);
  background:var(--surface);
  box-shadow:var(--shadow);
  transition:border-color .16s,box-shadow .16s,transform .16s,background .16s;
}
.card[hidden]{display:none}
.card[data-health="down"]{border-color:var(--down-bd)}
.card-dash:hover{
  border-color:var(--border-strong);
  background:var(--surface-hover);
  box-shadow:var(--shadow-hover);
  transform:translateY(-1px);
}
.card-dash.is-editing:hover{
  transform:none;
}
.card-dash:has(.card-link:focus-visible){
  outline:2px solid var(--accent);
  outline-offset:2px;
}
.card-header{
  display:flex;
  align-items:flex-start;
  justify-content:space-between;
  gap:.5rem;
}
.card-link,.card-title{
  display:flex;
  flex-direction:column;
  gap:.25rem;
  min-width:0;
  flex:1;
}
.card-link{
  color:inherit;
  text-decoration:none;
}
.card-link::after{
  content:"";
  position:absolute;
  inset:0;
  border-radius:var(--radius);
}
.card.is-editing .card-link::after{
  pointer-events:none;
}
.card-link:focus-visible{outline:none}
.card-top-actions{
  display:flex;
  align-items:center;
  gap:.3rem;
  flex:none;
}
.edit-btn{
  position:relative;
  z-index:2;
  display:inline-grid;
  place-items:center;
  width:28px;
  height:28px;
  padding:0;
  border-radius:8px;
  border:1px solid transparent;
  background:transparent;
  color:var(--muted);
  opacity:.45;
  cursor:pointer;
  transition:opacity .15s,border-color .15s,background .15s,color .15s;
}
.card:hover .edit-btn,.edit-btn:hover,.edit-btn:focus-visible{opacity:1}
.edit-btn:hover{border-color:var(--border-strong);background:var(--subtle);color:var(--ink)}
.edit-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.edit-btn .ico{width:.88rem;height:.88rem}
.card.is-editing .edit-btn{display:none}
.rename-form{
  position:relative;
  z-index:2;
  display:flex;
  flex-direction:column;
  gap:.5rem;
  padding:.65rem;
  border-radius:10px;
  border:1px solid var(--accent-bd);
  background:var(--bg);
}
.rename-input{
  width:100%;
  min-height:36px;
  padding:.4rem .65rem;
  border-radius:8px;
  border:1px solid var(--border);
  background:var(--surface);
  color:var(--ink);
  font:500 .9375rem/1.3 var(--font-sans);
}
.rename-input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.rename-actions{
  display:flex;
  align-items:center;
  gap:.4rem;
  flex-wrap:wrap;
}
.rename-btn{
  min-height:32px;
  padding:.35rem .7rem;
  border-radius:8px;
  border:1px solid var(--border);
  background:var(--surface);
  color:var(--ink);
  font:500 .8125rem/1 var(--font-sans);
  cursor:pointer;
  transition:border-color .15s,background .15s,color .15s;
}
.rename-btn:hover:not(:disabled){border-color:var(--border-strong);background:var(--subtle)}
.rename-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.rename-btn:disabled{opacity:.6;cursor:wait}
.rename-save{
  border-color:transparent;
  background:var(--btn-bg);
  color:#fff;
  font-weight:600;
}
.rename-save:hover:not(:disabled){border-color:transparent;background:var(--btn-hover)}
.rename-reset{
  margin-left:auto;
  color:var(--muted);
}
.rename-error{
  margin:0;
  color:var(--err-fg);
  font-size:.8125rem;
  line-height:1.35;
}
.rename-error[hidden]{display:none}
.name-row{
  display:flex;
  align-items:center;
  gap:.45rem;
  min-width:0;
}
.health-dot{
  width:.56rem;
  height:.56rem;
  border-radius:999px;
  flex:none;
  display:inline-block;
  background:var(--health-pending);
  transition:background .2s,border-color .2s,box-shadow .2s;
}
.card-health{position:relative;z-index:2}
.health-dot[data-state="pending"]{animation:health-pulse 1.2s ease-in-out infinite}
.health-dot[data-state="up"]{
  background:var(--health-up);
  box-shadow:0 0 0 2px var(--ok-bg);
}
.health-dot[data-state="down"]{
  background:var(--health-down);
  box-shadow:0 0 0 2px var(--down-bg);
}
.health-dot[data-state="access"]{
  background:transparent;
  border:2px solid var(--health-access);
}
@keyframes health-pulse{
  0%,100%{opacity:.35}
  50%{opacity:.95}
}
@media(prefers-reduced-motion:reduce){
  .health-dot[data-state="pending"]{animation:none}
}
.name{
  font-size:1.03125rem;
  font-weight:600;
  line-height:1.3;
  letter-spacing:-.01em;
  overflow-wrap:anywhere;
}
.arrow{
  color:var(--muted);
  opacity:.65;
  margin-top:.15rem;
  transition:transform .16s,color .16s,opacity .16s;
}
.card-dash:hover .arrow{
  color:var(--accent);
  opacity:1;
  transform:translate(2px,-2px);
}
.sub{
  font:400 .8125rem/1.35 var(--font-mono);
  color:var(--muted);
  overflow-wrap:anywhere;
}
.card-meta{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:.5rem;
  padding-top:.65rem;
  border-top:1px solid var(--border);
}
.badges{display:flex;flex-wrap:wrap;align-items:center;gap:.3rem;min-width:0}
.badge{
  display:inline-flex;
  align-items:center;
  padding:.17rem .46rem;
  border-radius:999px;
  border:1px solid var(--border);
  background:var(--subtle);
  color:var(--muted);
  font:600 .71rem/1.2 var(--font-sans);
  letter-spacing:.01em;
}
.badge-mcp{
  position:relative;
  z-index:2;
  gap:.34rem;
  background:var(--mcp-bg);
  color:var(--mcp-fg);
  border-color:var(--mcp-bd);
}
.badge-mcp .mcp-dot{width:.44rem;height:.44rem}
.badge-mcp[data-mcp-health="down"]{
  background:var(--down-bg);
  color:var(--down-fg);
  border-color:var(--down-bd);
}
.badge-llm[data-llm="claude"]{background:var(--claude-bg);color:var(--claude-fg);border-color:var(--claude-bd)}
.badge-llm[data-llm="gemini"]{background:var(--gemini-bg);color:var(--gemini-fg);border-color:var(--gemini-bd)}
.badge-llm[data-llm="meta-muse"]{background:var(--muse-bg);color:var(--muse-fg);border-color:var(--muse-bd)}
.copy-btn{
  position:relative;
  z-index:2;
  display:inline-flex;
  align-items:center;
  gap:.35rem;
  min-height:32px;
  padding:.3rem .62rem;
  border-radius:8px;
  border:1px solid var(--border);
  background:var(--bg);
  color:var(--muted);
  font:500 .75rem/1 var(--font-sans);
  cursor:pointer;
  flex:none;
  transition:border-color .15s,background .15s,color .15s;
}
.copy-btn:hover{border-color:var(--border-strong);background:var(--subtle);color:var(--ink)}
.copy-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.copy-btn .ico{width:.85rem;height:.85rem}
.copy-btn .ico-check{display:none}
.copy-btn.is-copied{
  border-color:var(--ok-bd);
  background:var(--ok-bg);
  color:var(--ok-fg);
}
.copy-btn.is-copied .ico-copy{display:none}
.copy-btn.is-copied .ico-check{display:inline-block}
.empty{
  padding:2.25rem 1.5rem;
  border-radius:var(--radius);
  border:1px dashed var(--border-strong);
  background:var(--surface);
  text-align:center;
  color:var(--muted);
}
.empty[hidden]{display:none}
.empty p{margin:0 0 1rem}
.btn-primary{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:.45rem;
  min-height:40px;
  padding:.55rem 1.05rem;
  border-radius:10px;
  border:1px solid transparent;
  background:var(--btn-bg);
  color:#fff;
  font:600 .875rem/1 var(--font-sans);
  text-decoration:none;
  cursor:pointer;
  transition:background .15s;
}
.btn-primary:hover{background:var(--btn-hover)}
.btn-primary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.error-card{
  max-width:34rem;
  margin:2.5rem auto;
  padding:1.75rem;
  border-radius:16px;
  border:1px solid var(--err-bd);
  background:var(--surface);
  box-shadow:var(--shadow);
}
.error-head{
  display:flex;
  align-items:center;
  gap:.65rem;
  color:var(--err-fg);
  font-weight:700;
  font-size:1.05rem;
  margin:0 0 .6rem;
}
.error-card p{margin:0 0 1.25rem;color:var(--muted);line-height:1.5}
footer{
  margin-top:auto;
  padding-top:1.5rem;
  border-top:1px solid var(--border);
  display:flex;
  justify-content:space-between;
  align-items:center;
  flex-wrap:wrap;
  gap:.5rem 1rem;
  color:var(--muted);
  font-size:.8125rem;
}
.build{font-family:var(--font-mono);font-size:.75rem}
@media(pointer:coarse){
  .kbd{display:none}
  .chip{min-height:40px;padding:.5rem .9rem}
  .copy-btn{min-height:38px;padding:.4rem .75rem}
  .edit-btn{width:36px;height:36px;opacity:.8}
  .rename-btn{min-height:38px;padding:.45rem .85rem}
  .rename-input{min-height:40px}
}
@media print{
  footer,.toolbar,.refresh,.copy-btn,.edit-btn,.rename-form{display:none}
  body{background:#fff}
  .card{box-shadow:none;break-inside:avoid}
}
`;

export function layout(content, build, summary = '', script = 'app.js', title = 'Index') {
  const scriptTag = script ? `<script src="/${script}?v=${esc(build)}" defer></script>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#f6f7f9" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0c0f14" media="(prefers-color-scheme: dark)">
<title>${esc(title)}</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icon.svg">
<link rel="manifest" href="/manifest.webmanifest">
<style>${CSS}</style>
${scriptTag}
</head>
<body>
<div class="shell">
<header class="topbar">
  <div class="brand">
    ${ICONS.brand}
    <div>
      <h1>${esc(title)}</h1>
      ${summary ? `<p class="summary">${esc(summary)}</p>` : ''}
    </div>
  </div>
  <nav class="topnav">
    ${title === 'Index' ? `<a class="refresh" href="/search">${ICONS.search}<span>Search</span></a>
    <a class="refresh" href="/search#connect"><span>Connect MCP</span></a>` : '<a class="refresh" href="/"><span>All apps</span></a>'}
    <a class="refresh" href="${title === 'Index' ? '/' : '/search'}">${ICONS.refresh}<span>Refresh</span></a>
  </nav>
</header>
<main>
${content}
</main>
<footer>
  <span class="build">Build ${esc(build)}</span>
  <span>Live from Cloudflare</span>
</footer>
</div>
</body>
</html>`;
}

const llmBadges = (llms) =>
  llms.map((l) => `<span class="badge badge-llm" data-llm="${esc(slug(l))}">${esc(l)}</span>`).join('');

const copyButton = (host, name, label) =>
  `<button type="button" class="copy-btn" data-copy="https://${esc(host)}/mcp" title="Copy https://${esc(host)}/mcp" aria-label="Copy MCP URL for ${esc(name)}">${ICONS.copy}${ICONS.check}<span class="copy-label">${esc(label)}</span></button>`;

const editButton = (name) =>
  `<button type="button" class="edit-btn" title="Rename ${esc(name)}" aria-label="Rename ${esc(name)}">${ICONS.edit}</button>`;

const searchTokens = ({ name, sub, host, hasMcp, llms }) =>
  [name, sub, host, hasMcp ? 'mcp' : '', ...(hasMcp ? llms : [])].join(' ').toLowerCase();

const cardAttrs = (site) => {
  const { host, sub, name, defaultName = name, isCustom = false, mcpOnly = false, hasMcp, llms } = site;
  const shownLlms = hasMcp ? llms : [];
  return (
    `data-host="${esc(host)}" data-sub="${esc(sub)}" data-default-name="${esc(defaultName)}" ` +
    `data-custom="${isCustom ? 'true' : 'false'}" data-mcp-only="${mcpOnly ? 'true' : 'false'}" ` +
    `data-search="${esc(searchTokens(site))}" ` +
    `data-mcp="${hasMcp ? 'true' : 'false'}" data-llms="${esc(shownLlms.map(slug).join('|'))}"`
  );
};

const healthDot = (cls, label) =>
  `<span class="health-dot ${cls}" data-state="pending" title="${esc(label)}" aria-label="${esc(label)}"></span>`;

const dashboardCard = (site, canRename) => {
  const { host, sub, name, hasMcp, llms } = site;
  const meta = hasMcp
    ? `<div class="card-meta"><div class="badges"><span title="Checking MCP health…" class="badge badge-mcp">MCP${healthDot('mcp-dot', 'Checking MCP health')}</span>${llmBadges(llms)}</div>${copyButton(host, name, '/mcp')}</div>`
    : '';
  return (
    `<li class="card card-dash" ${cardAttrs(site)}>` +
    `<div class="card-header">` +
    `<a class="card-link" href="https://${esc(host)}/"><span class="name-row">${healthDot('card-health', 'Checking dashboard health')}<span class="name">${esc(name)}</span></span><span class="sub">${esc(sub)}</span></a>` +
    `<div class="card-top-actions">${canRename ? editButton(name) : ''}${ICONS.arrow}</div>` +
    `</div>${meta}</li>`
  );
};

const mcpCard = (site, canRename) => {
  const { host, sub, name, llms } = site;
  const actions = canRename ? `<div class="card-top-actions">${editButton(name)}</div>` : '';
  return (
    `<li class="card card-mcp" ${cardAttrs(site)}>` +
    `<div class="card-header">` +
    `<div class="card-title"><span class="name-row">${healthDot('card-health', 'Checking MCP health')}<span class="name">${esc(name)}</span></span><span class="sub">${esc(sub)}</span></div>` +
    `${actions}` +
    `</div>` +
    `<div class="card-meta"><div class="badges"><span class="badge badge-mcp">MCP</span>${llmBadges(llms)}</div>${copyButton(host, name, '/mcp')}</div>` +
    `</li>`
  );
};

// No health dot and no data-host: there is nothing to check
const installCard = ({ name, kind, url }) =>
  `<li class="card card-dash card-install" data-search="${esc(`${name} ${kind} install`.toLowerCase())}" data-mcp="false" data-llms="">` +
  `<div class="card-header">` +
  `<a class="card-link" href="${esc(url)}"><span class="name-row"><span class="name">${esc(name)}</span></span><span class="sub">${esc(new URL(url).hostname)}</span></a>` +
  `<div class="card-top-actions">${ICONS.arrow}</div>` +
  `</div>${kind ? `<div class="card-meta"><div class="badges"><span class="badge">${esc(kind)}</span></div></div>` : ''}</li>`;

function renderToolbar(sites) {
  const anyMcp = sites.some((s) => s.hasMcp);
  const activeLlms = [...new Set(sites.flatMap((s) => (s.hasMcp ? s.llms : [])))].sort();
  const chips = [
    '<button type="button" class="chip is-active" data-filter="all" aria-pressed="true">All</button>',
    '<button type="button" class="chip chip-down" data-filter="down" aria-pressed="false" hidden>Down</button>',
    ...(anyMcp ? ['<button type="button" class="chip" data-filter="mcp" aria-pressed="false">MCP</button>'] : []),
    ...activeLlms.map(
      (l) => `<button type="button" class="chip" data-filter="${esc(slug(l))}" aria-pressed="false">${esc(l)}</button>`,
    ),
  ];
  return (
    `<div class="toolbar" role="search">` +
    `<div class="search-wrap">${ICONS.search}` +
    `<input id="search" type="search" placeholder="Filter apps or AI clients…" autocomplete="off" spellcheck="false" aria-label="Filter apps">` +
    `<kbd class="kbd" aria-hidden="true">/</kbd>` +
    `<button type="button" id="search-clear" hidden aria-label="Clear search">&times;</button>` +
    `</div>` +
    `<div class="chips" role="group" aria-label="Filter by capability">${chips.join('')}</div>` +
    `</div>`
  );
}

export function renderIndex({ sites, namesComplete, llmsComplete, customNamesComplete = true, canRename = false, install = { apps: [], ok: true } }, build) {
  const alerts = [];
  if (!namesComplete) {
    alerts.push(
      `<div class="banner" role="status">${ICONS.alert}<span>Some app names could not be loaded, so those entries show their subdomain. The list itself is complete.</span></div>`,
    );
  }
  if (!customNamesComplete) {
    alerts.push(
      `<div class="banner" role="status">${ICONS.alert}<span>Custom names could not be loaded, so entries show their default names.</span></div>`,
    );
  }
  if (!llmsComplete) {
    alerts.push(
      `<div class="banner" role="status">${ICONS.alert}<span>Cloudflare did not say which AI apps use each MCP, so none are shown.</span></div>`,
    );
  }
  if (!install.ok) {
    alerts.push(
      `<div class="banner" role="status">${ICONS.alert}<span>Some installed apps could not be read from the INSTALL_APPS setting, so they are missing below.</span></div>`,
    );
  }
  const alertBlock = alerts.length ? `<div class="alerts">${alerts.join('')}</div>` : '';

  if (!sites.length) {
    return layout(
      `${alertBlock}<div class="empty"><p>No subdomains yet. New ones appear here once they are in Cloudflare DNS.</p></div>`,
      build,
      '0 apps',
      '',
    );
  }

  const dashboards = sites.filter((s) => !s.mcpOnly);
  const mcp = sites.filter((s) => s.mcpOnly);
  const mcpCount = sites.filter((s) => s.hasMcp).length;
  const summaryParts = [
    `${sites.length} ${sites.length === 1 ? 'app' : 'apps'}`,
    ...(mcpCount ? [`${mcpCount} with MCP`] : []),
    ...(install.apps.length ? [`${install.apps.length} to install`] : []),
  ];

  const legend = dashboards.some((s) => s.hasMcp) && llmsComplete
    ? `<p class="about">Badges show AI activity in the last ${LLM_DAYS} days.</p>`
    : '';

  const dashboardSection = dashboards.length
    ? `<section class="section" data-section="dashboards">` +
      `<div class="section-head"><div class="section-title"><h2>Dashboards</h2><span class="section-count">${dashboards.length}</span></div>${legend}</div>` +
      `<ul class="grid">${dashboards.map((s) => dashboardCard(s, canRename)).join('')}</ul></section>`
    : '';

  const mcpSection = mcp.length
    ? `<section class="section" data-section="mcp">` +
      `<div class="section-head"><div class="section-title"><h2>MCP only</h2><span class="section-count">${mcp.length}</span></div>` +
      `<p class="about">No web page to open. Copy the endpoint to connect an AI app.</p></div>` +
      `<ul class="grid">${mcp.map((s) => mcpCard(s, canRename)).join('')}</ul></section>`
    : '';

  const installSection = install.apps.length
    ? `<section class="section" data-section="install">` +
      `<div class="section-head"><div class="section-title"><h2>Installed on devices</h2><span class="section-count">${install.apps.length}</span></div>` +
      `<p class="about">Phone and TV apps. There is nothing to health-check.</p></div>` +
      `<ul class="grid">${install.apps.map(installCard).join('')}</ul></section>`
    : '';

  const noResults =
    '<div id="no-results" class="empty" hidden><p>No apps match your current filter.</p>' +
    '<button type="button" id="reset-filters" class="btn-primary">Reset filters</button></div>';

  return layout(
    alertBlock + renderToolbar(sites) + dashboardSection + mcpSection + installSection + noResults,
    build,
    summaryParts.join(' · '),
  );
}

export const renderError = (build) =>
  layout(
    `<div class="error-card" role="alert">` +
      `<div class="error-head">${ICONS.alert}<span>Couldn&rsquo;t load subdomains</span></div>` +
      `<p>Cloudflare did not return the list of subdomains. Your sites are not affected.</p>` +
      `<a class="btn-primary" href="/">${ICONS.refresh}<span>Try again</span></a>` +
      `</div>`,
    build,
    '',
    '',
  );
