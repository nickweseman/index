import { handleRegister } from '../../src/search/oauth.js';

export const onRequestPost = ({ request, env }) => handleRegister(request, env);
