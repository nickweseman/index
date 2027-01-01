import { handleMcp } from '../src/search/mcp-server.js';

export const onRequest = ({ request, env, waitUntil }) => handleMcp(request, { env, fetchFn: fetch, waitUntil });
