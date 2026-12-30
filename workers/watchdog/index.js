import { runWatchdog } from './watchdog.js';

export default {
  async scheduled(controller, env) {
    await runWatchdog(env, fetch, controller?.scheduledTime ?? Date.now());
  },

  fetch() {
    return new Response('Not Found', { status: 404 });
  },
};
