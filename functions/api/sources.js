import { handleSources } from '../../src/search/web.js';

export const onRequestPost = ({ request, env, waitUntil }) => handleSources(request, { env, fetchFn: fetch, waitUntil });
