import { handleSearch } from '../../src/search/web.js';

export const onRequestPost = ({ request, env, waitUntil }) => handleSearch(request, { env, fetchFn: fetch, waitUntil });
