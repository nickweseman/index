import { handleHealthCheck } from '../../src/health.js';

export const onRequestPost = ({ request, env }) => handleHealthCheck(request, env, fetch);
