import { handleMetadata } from '../../src/search/oauth.js';

export const onRequestGet = ({ params, env }) => handleMetadata((params.route ?? []).join('/'), env);
