import { handleConnect } from '../../src/search/web.js';

export const onRequestPost = ({ request, env, waitUntil }) => handleConnect(request, { env, fetchFn: fetch, waitUntil });
