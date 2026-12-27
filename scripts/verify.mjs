/**
 * Repo checks that don't need a running worker:
 *  - menu prices in the seed migration match context/business-profile.json
 *  - required files exist
 *  - no secrets / local state committed
 */
import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

let failed = false;
const fail = (m) => {
  console.error(`[FAIL] ${m}`);
  failed = true;
};

for (const f of [
  'wrangler.toml',
  'db/migrations/0001_initial_schema.sql',
  'db/migrations/0002_seed_menu.sql',
  'context/business-profile.json',
  'src/index.ts',
  'public/shop.js',
  'public/admin.js',
  'public/pos.js',
  'public/escpos.js',
  'public/printer.js',
  'public/print-orders.js',
  'public/notes.js',
  'public/service.js',
  'public/manifest.webmanifest',
]) {
  if (!existsSync(f)) fail(`missing ${f}`);
}

const profile = JSON.parse(readFileSync('context/business-profile.json', 'utf8'));
// Menu items can be added by later migrations, so check the seed and every migration after it.
const seed = readdirSync('db/migrations')
  .filter((f) => f.endsWith('.sql') && f >= '0002')
  .sort()
  .map((f) => readFileSync(`db/migrations/${f}`, 'utf8'))
  .join('\n');
for (const item of profile.menu) {
  const m = seed.match(new RegExp(`\\('${item.code}',[^\\n]*?, (\\d+), (\\d+), ([01]), [01], \\d+\\)`));
  if (!m) fail(`seed missing ${item.code}`);
  else {
    if (Number(m[1]) !== item.price_cents) fail(`${item.code} price ${m[1]} != profile ${item.price_cents}`);
    if (Number(m[2]) !== item.wrap_units) fail(`${item.code} wrap_units ${m[2]} != profile ${item.wrap_units}`);
  }
}
for (const mod of profile.modifiers) {
  const m = seed.match(new RegExp(`\\('${mod.code}', '[^']*', (\\d+),`));
  // A later migration may have changed the price.
  const later = [...seed.matchAll(new RegExp(`UPDATE modifiers SET price_delta_cents = (\\d+) WHERE code = '${mod.code}'`, 'g'))].pop();
  const cents = Number((later ?? m)?.[1]);
  if (!m) fail(`seed missing modifier ${mod.code}`);
  else if (cents !== mod.price_delta_cents) fail(`${mod.code} delta ${cents} != profile ${mod.price_delta_cents}`);
}

let tracked = [];
try {
  tracked = execSync('git ls-files', { encoding: 'utf8' }).split('\n').filter(Boolean);
} catch {
  /* not a git checkout */
}
for (const f of tracked) {
  if (f === '.dev.vars' || f.startsWith('.wrangler/') || f.startsWith('node_modules/')) fail(`must not be committed: ${f}`);
  // Only brand artwork, menu food photos and docs images may be committed (never customer screenshots).
  if (/\.(png|jpe?g|webp|heic)$/i.test(f) && !f.startsWith('docs/') && !f.startsWith('public/brand/') && !f.startsWith('public/menu/')) fail(`image committed outside docs/, public/brand/ or public/menu/: ${f}`);
}
const secretLike = /(EAA[A-Za-z0-9]{30,}|sk-[A-Za-z0-9]{20,}|CLOUDFLARE_API_TOKEN\s*=\s*\S{20,})/;
for (const f of tracked.filter((f) => /\.(ts|js|mjs|toml|json|sql|md|yml)$/.test(f))) {
  if (secretLike.test(readFileSync(f, 'utf8'))) fail(`possible secret in ${f}`);
}

if (failed) process.exit(1);
console.log(`[PASS] verify: ${profile.menu.length} menu items and ${profile.modifiers.length} options match the seed; no secrets or local state tracked.`);
