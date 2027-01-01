// Stores the source tokens the search needs. Run in a terminal on the PC that has the local secrets store:
//   node scripts/connect-sources.mjs <zone> <subdomain> [<subdomain> ...] [--mint]
// For each source: copy its bearer token, press Enter. The token is tried against that source's /mcp, saved in the local
// store, and set as a Cloudflare Pages secret. No value is ever shown. --mint also makes this site's own /mcp token.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { EXTERNAL_SOURCES, pickAdapter } from '../src/search/adapters.js';
import { tokenName } from '../src/search/engine.js';
import { createClient } from '../src/search/mcp-client.js';

const PROJECT = 'index-page';
const STORE = process.env.SECRETS_RUNNER_DIR || fileURLToPath(new URL('../../maker_checker', import.meta.url));
const args = process.argv.slice(2);
const mint = args.includes('--mint');
const [zone, ...subs] = args.filter((a) => !a.startsWith('--'));
if (!zone?.includes('.') || (!subs.length && !mint)) {
  console.error('Usage: node scripts/connect-sources.mjs <zone> <subdomain> [...] [--mint]');
  process.exit(1);
}

const readClipboard = () => spawnSync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8' }).stdout.trim();
const writeClipboard = (text) => spawnSync('clip.exe', [], { input: text }).status === 0;
function store(...command) {
  const { status, stdout, stderr } = spawnSync('python', ['-m', 'runner', 'secrets', ...command], { cwd: STORE, encoding: 'utf8' });
  if (status !== 0) throw new Error((stderr || stdout || 'the secrets store failed').trim().slice(-300));
}

const ask = createInterface({ input: process.stdin, output: process.stdout });
const saved = [];
for (const sub of subs) {
  const url = EXTERNAL_SOURCES.find((s) => s.sub === sub)?.url ?? `https://${sub}.${zone}/mcp`;
  for (;;) {
    const answer = await ask.question(`\n${sub}: copy its token, then press Enter (s = skip): `);
    if (answer.trim().toLowerCase() === 's') break;
    const token = readClipboard();
    if (!token || /\s/.test(token)) {
      console.log('  The clipboard does not hold a token. Copy it again.');
      continue;
    }
    try {
      const tools = await createClient({ url, token, fetchFn: fetch, signal: AbortSignal.timeout(10000) }).listTools();
      console.log(`  Works: ${tools.length} tools, ${pickAdapter(tools) ? 'searchable' : 'no search tool'}.`);
    } catch (err) {
      // An app that is offline cannot confirm its token. Keep it only when the owner says so.
      const keep = err.status === 'unreachable' && (await ask.question(`  ${err.message}, so the token could not be checked. Save it anyway? (y/n): `)).trim().toLowerCase() === 'y';
      if (!keep) {
        console.log(`  Not saved: ${err.message}. Copy the right token, or skip.`);
        continue;
      }
    }
    store('set', PROJECT, tokenName(sub)); // takes the clipboard, then clears it
    saved.push(tokenName(sub));
    break;
  }
}

let own = null;
if (mint) {
  own = randomBytes(32).toString('base64url');
  writeClipboard(createHash('sha256').update(own).digest('hex'));
  store('set', PROJECT, 'MCP_BEARER_TOKEN_HASH');
  saved.push('MCP_BEARER_TOKEN_HASH');
}
ask.close();
if (saved.length) {
  console.log(`\nSetting ${saved.length} secrets in Cloudflare. This takes a few seconds each.`);
  store('put', PROJECT, ...saved, '--pages');
  console.log(`Done: ${saved.join(', ')}\nThey take effect with the next deploy.`);
}
if (own) {
  console.log(writeClipboard(own) ? "\nThis site's own /mcp token is on your clipboard. Save it in your password manager now." : '\nThe clipboard could not be written. Run again with --mint.');
}
