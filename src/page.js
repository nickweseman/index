import { LLM_DAYS } from './llms.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
:root{color-scheme:light dark;--paper:#f3f5f1;--ink:#17251f;--soft:#52635b;--rule:#aebbb3;--mark:#a3341f}
@media(prefers-color-scheme:dark){:root{--paper:#121a17;--ink:#e6ece7;--soft:#9aaba2;--rule:#45554d;--mark:#f08a6c}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:1.1875rem/1.4 Constantia,"Iowan Old Style",Palatino,Georgia,serif}
.sheet{max-width:62rem;margin:0 auto;padding:clamp(1.5rem,5vw,4rem) clamp(1.25rem,5vw,3rem) 2rem}
h1{font-size:clamp(2.25rem,6vw,3.25rem);font-weight:400;line-height:1.1;letter-spacing:-.02em;margin:0 0 clamp(1.5rem,4vw,2.75rem)}
ul{list-style:none;margin:0;padding:0}
.index{columns:2 22rem;column-gap:4rem}
.letter{break-inside:avoid;display:grid;grid-template-columns:2rem 1fr;padding-bottom:.75rem}
h2{margin:0 0 1rem;padding-bottom:.35rem;border-bottom:1px solid var(--rule);font-size:1.5rem;font-weight:400;line-height:1.25}
.about{margin:0 0 .75rem;color:var(--soft);font-size:1rem}
.mcp{margin-top:2.25rem}
.mcp li{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 .5rem;padding:.55rem 0}
.address{font:.9375rem/1.4 Consolas,ui-monospace,Menlo,monospace;overflow-wrap:anywhere;user-select:all;-webkit-user-select:all}
h3{margin:0;padding-top:.55rem;font-size:1.1875rem;line-height:1.4;font-weight:700;color:var(--mark)}
a{display:flex;align-items:baseline;gap:.5rem;min-height:44px;padding:.55rem 0;color:inherit;text-decoration:none}
.name{overflow-wrap:anywhere}
.llms{margin:-.5rem 0 .4rem;color:var(--soft);font-size:1rem;pointer-events:none}
.mcp .llms{flex-basis:100%;margin:0}
.lead{flex:1;min-width:1rem;border-bottom:2px dotted var(--rule)}
.sub{flex:none;max-width:60%;color:var(--soft);font-size:1rem;overflow-wrap:anywhere}
a:hover .name,a:focus-visible .name{text-decoration:underline;text-decoration-color:var(--mark);text-underline-offset:.2em}
a:hover .lead{border-color:var(--mark)}
a:focus-visible{outline:2px solid var(--mark);outline-offset:2px}
.note{max-width:38rem;margin:0 0 2rem;padding-left:1rem;border-left:3px solid var(--mark)}
.retry{display:inline;color:var(--mark);text-decoration:underline}
footer{margin-top:2.5rem;color:var(--soft);font-size:.875rem}
@media print{footer{display:none}}
`;

function layout(content, build) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Index</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>${CSS}</style>
</head>
<body>
<div class="sheet">
<main>
<h1>Index</h1>
${content}
</main>
<footer>Build ${esc(build)}</footer>
</div>
</body>
</html>`;
}

function groupByLetter(sites) {
  const groups = new Map();
  for (const site of sites) {
    const first = site.name.charAt(0).toUpperCase();
    const letter = /[A-Z]/.test(first) ? first : '#';
    if (!groups.has(letter)) groups.set(letter, []);
    groups.get(letter).push(site);
  }
  return groups;
}

const llmLine = (label, llms) => {
  const text = [label, llms.join(', ')].filter(Boolean).join(': ');
  return text ? `<p class="llms">${esc(text)}</p>` : '';
};

const mcpEntry = ({ host, name, llms }) =>
  `<li><span class="name">${esc(name)}</span><span class="lead"></span><span class="address">${esc(host)}/mcp</span>${llmLine('', llms)}</li>`;

const entry = ({ host, sub, name, hasMcp, llms }) =>
  `<li><a href="https://${esc(host)}/"><span class="name">${esc(name)}</span><span class="lead"></span><span class="sub">${esc(sub)}</span></a>${hasMcp ? llmLine('MCP', llms) : ''}</li>`;

export function renderIndex({ sites, namesComplete, llmsComplete }, build) {
  const nameNote = namesComplete
    ? ''
    : '<p class="note">Some app names could not be loaded, so those entries show their subdomain. The list itself is complete.</p>';
  const llmNote = llmsComplete
    ? ''
    : '<p class="note">Cloudflare did not say which AI apps use each MCP, so none are shown.</p>';
  const note = nameNote + llmNote;
  if (!sites.length) return layout(`${note}<p>No subdomains yet. New ones appear here once they are in Cloudflare DNS.</p>`, build);
  const dashboards = sites.filter((s) => !s.mcpOnly);
  const mcp = sites.filter((s) => s.mcpOnly);
  const letters = [...groupByLetter(dashboards)].map(
    ([letter, list]) => `<section class="letter"><h3>${letter}</h3><ul>${list.map(entry).join('')}</ul></section>`,
  );
  const legend = dashboards.some((s) => s.hasMcp)
    ? `<p class="about">MCP marks an app that AI apps can connect to: add /mcp to its address.${llmsComplete ? ` The names after it are the AI apps that used it in the last ${LLM_DAYS} days.` : ''}</p>`
    : '';
  const dashboardList = dashboards.length
    ? `<section><h2>Dashboards</h2>${legend}<div class="index">${letters.join('\n')}</div></section>`
    : '';
  const mcpList = mcp.length
    ? `<section class="mcp"><h2>MCP only</h2><p class="about">No page to open. Use the address to connect an AI app.</p><ul>${mcp.map(mcpEntry).join('')}</ul></section>`
    : '';
  return layout(note + dashboardList + mcpList, build);
}

export const renderError = (build) =>
  layout('<p class="note">Cloudflare did not return the list of subdomains. Your sites are not affected. <a class="retry" href="/">Try again</a></p>', build);
