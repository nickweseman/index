// Writes the commit shown in the footer. Cloudflare Pages bundles functions/ after this runs.
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const sha = process.env.CF_PAGES_COMMIT_SHA || execSync('git rev-parse --short=7 HEAD').toString().trim();
const file = new URL('../src/build.generated.js', import.meta.url);
writeFileSync(file, `export const BUILD = ${JSON.stringify(sha.slice(0, 7))};\n`);
console.log(`Build ${sha.slice(0, 7)}`);
