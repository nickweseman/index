import { discover } from './discover.js';
import { parseInstallApps } from './installable.js';
import { renderError, renderIndex } from './page.js';

export const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export async function handle(env, fetchFn, build) {
  try {
    return new Response(renderIndex({ ...(await discover(env, fetchFn)), install: parseInstallApps(env.INSTALL_APPS) }, build), { headers: HEADERS });
  } catch (err) {
    console.error('Discovery failed:', err.message);
    return new Response(renderError(build), { status: 502, headers: HEADERS });
  }
}
