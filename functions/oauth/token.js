import { handleToken } from '../../src/search/oauth.js';

export const onRequestPost = ({ request, env }) => handleToken(request, env);
