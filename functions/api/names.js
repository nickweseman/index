import { handleNameUpdate } from '../../src/names.js';

export const onRequestPut = ({ request, env }) => handleNameUpdate(request, env);
export const onRequestDelete = ({ request, env }) => handleNameUpdate(request, env);
