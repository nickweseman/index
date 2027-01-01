// Local demo of /search on invented data: node tests/support/demo-server.mjs [--down]. Not deployed.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { handle } from '../../src/handle.js';
import { handleConnect, handleSearch, handleSources, renderSearch } from '../../src/search/web.js';
import { createWorld } from './world.js';

const world = createWorld({ noToken: ['receipts'], down: process.argv.includes('--down') ? { bank: 'http', files: 'hang' } : {}, extraEnv: { SEARCH_DEV: '1' } });
const PORT = Number(process.env.PORT || 8788);
const asset = (name, type) => new Response(readFileSync(new URL(`../../public/${name}`, import.meta.url)), { headers: { 'content-type': type } });

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const request = new Request(url, { method: req.method, headers: req.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
  const routes = {
    '/': () => handle(world.env, world.fetchFn, 'demo'),
    '/search': () => renderSearch('demo'),
    '/api/search': () => handleSearch(request, world),
    '/api/connect': () => handleConnect(request, world),
    '/api/sources': () => handleSources(request, world),
    '/app.js': () => asset('app.js', 'text/javascript'),
    '/search.js': () => asset('search.js', 'text/javascript'),
    '/icon.svg': () => asset('icon.svg', 'image/svg+xml'),
  };
  const answer = (await routes[url.pathname]?.()) ?? new Response('Not found', { status: 404 });
  res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
}).listen(PORT, '127.0.0.1', () => console.log(`Demo on http://localhost:${PORT}/search`));
