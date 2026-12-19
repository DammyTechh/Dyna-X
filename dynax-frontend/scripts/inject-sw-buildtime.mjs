// Stamps public/sw.js with a real build timestamp before `next build` runs.
// Next/Vercel serve public/ as-is from the build output — there is no
// post-build copy step to hook into — so this must run as a "prebuild"
// script, not "postbuild". Each Vercel build is a fresh, ephemeral checkout
// of the git repo, so mutating public/sw.js here never touches the
// committed placeholder in git.
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const publicSwPath = join(process.cwd(), 'public/sw.js');
const PLACEHOLDER = 'dynax-__BUILD_TIME__';
const timestamp = Date.now().toString();

const content = readFileSync(publicSwPath, 'utf8');

if (!content.includes(PLACEHOLDER)) {
  console.error(`SW timestamp injection skipped: placeholder "${PLACEHOLDER}" not found in public/sw.js`);
  process.exit(0);
}

writeFileSync(publicSwPath, content.replace(PLACEHOLDER, `dynax-${timestamp}`));
console.log(`SW cache name stamped: dynax-${timestamp}`);
