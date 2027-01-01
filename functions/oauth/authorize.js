import { handleAuthorize } from '../../src/search/oauth.js';

export const onRequestGet = ({ request, env }) => handleAuthorize(request, env, fetch);
export const onRequestPost = ({ request, env }) => handleAuthorize(request, env, fetch);
