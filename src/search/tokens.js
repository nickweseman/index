// Source tokens pasted on /search. Each is encrypted (AES-256-GCM) with the TOKEN_KEY secret before it is saved in D1, so
// the database alone is useless, and bound to its source's address, so it can never be read back for another one.
import { database } from './oauth.js';

const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const text64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));

export const canSaveTokens = (env) => Boolean(env.DB && env.TOKEN_KEY);

async function keyOf(env) {
  const raw = bytes(env.TOKEN_KEY.trim());
  if (raw.length !== 32) throw new Error('TOKEN_KEY must be 32 bytes in base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const boundTo = (source) => new TextEncoder().encode(`${source.sub}|${source.url}`);

export async function saveToken(env, source, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: boundTo(source) }, await keyOf(env), new TextEncoder().encode(token));
  const db = await database(env);
  await db.run('INSERT OR REPLACE INTO source_tokens (sub, iv, sealed, saved) VALUES (?, ?, ?, ?)', source.sub, text64(iv), text64(sealed), Math.floor(Date.now() / 1000));
}

export async function removeToken(env, sub) {
  const db = await database(env);
  await db.run('DELETE FROM source_tokens WHERE sub = ?', sub);
}

/**
 * Adds `token` and `via` ('page' or 'secret') to each source. A pasted token wins over a Cloudflare secret. One that cannot
 * be read sets `tokenError`, so it is reported as a failure and not as "no token".
 */
export async function withTokens(env, sources, secretName) {
  let rows = [];
  let key = null;
  let broken = false;
  if (canSaveTokens(env)) {
    try {
      const db = await database(env);
      [rows, key] = await Promise.all([db.all('SELECT sub, iv, sealed FROM source_tokens'), keyOf(env)]);
    } catch (err) {
      console.error('Reading saved tokens failed:', err.message);
      broken = true;
    }
  }
  const saved = new Map(rows.map((r) => [r.sub, r]));
  return Promise.all(
    sources.map(async (source) => {
      const row = saved.get(source.sub);
      let tokenError = broken;
      if (row) {
        try {
          const open = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(row.iv), additionalData: boundTo(source) }, key, bytes(row.sealed));
          return { ...source, token: new TextDecoder().decode(open), via: 'page' };
        } catch {
          console.error(`The saved token for ${source.sub} cannot be decrypted`);
          tokenError = true;
        }
      }
      const secret = env[secretName(source.sub)]?.trim();
      if (secret) return { ...source, token: secret, via: 'secret' };
      return { ...source, token: null, via: null, ...(tokenError ? { tokenError: true } : {}) };
    }),
  );
}
