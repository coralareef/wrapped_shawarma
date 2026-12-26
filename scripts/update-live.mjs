/**
 * Puts this version on the live shop, from the owner's laptop:  npm run update-live
 * Log in → find the database → back it up → update it → deploy → check the shop. Stops at the first problem.
 */
import { execSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';

const SHOP = process.env.BASE_URL || 'https://wrapped-order.wrapped-brunei.workers.dev';
let touched = false;
process.on('uncaughtException', (e) => {
  console.error(`\nSTOPPED: ${e.message.split('\n')[0]}`);
  console.error(e.stderr ? e.stderr.toString() : '');
  console.error(touched ? 'The update had already started. Send this screen to Claude before you try again.' : 'The live shop was not changed.');
  process.exit(1);
});
const step = (s) => console.log(`\n=== ${s}`);
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const read = (cmd) => execSync(cmd, { stdio: ['inherit', 'pipe', 'pipe'] }).toString();
const stop = (msg) => {
  console.error(`\nSTOPPED: ${msg}`);
  process.exit(1);
};

step('1 of 6: is the shop closed?');
const { run: open } = await (await fetch(`${SHOP}/api/public/storefront`)).json();
if (open && !process.argv.includes('--while-open')) stop(`preorders are open (${open.name}). Pause them in the dashboard first, then run this again. Nothing was changed.`);
console.log('Yes, no preorders open.');

step('2 of 6: Cloudflare login (a browser window may open, tap Allow)');
const list = () => JSON.parse(read('npx wrangler d1 list --json').replace(/^[^[]*/, ''));
let databases;
try {
  databases = list();
} catch {
  run('npx wrangler login');
  databases = list();
}

step('3 of 6: find your database');
const db = databases.find((d) => d.name === 'wrapped-orders');
if (!db) stop('this Cloudflare account has no "wrapped-orders" database. Wrong account? Run: npx wrangler logout. Nothing was changed.');
writeFileSync('wrangler.toml', readFileSync('wrangler.toml', 'utf8').replace(/^database_id = ".*"/m, `database_id = "${db.uuid}"`));
console.log('Found it.');

step('4 of 6: back up your orders');
const file = `backup-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.sql`;
run(`npx wrangler d1 export wrapped-orders --remote --output=${file}`);
if (statSync(file).size < 1000) stop('the backup looks empty. Nothing was changed.');
console.log(`Saved as ${file}. It has customer details: keep it private.`);

step('5 of 6: update the shop (press Y if it asks)');
touched = true;
run('npx wrangler d1 migrations apply DB --remote');
run('npx wrangler deploy');

step('6 of 6: check the live shop');
execSync('node scripts/smoke.mjs', { stdio: 'inherit', env: { ...process.env, BASE_URL: SHOP } });
console.log('\nDONE. The update is live.');
