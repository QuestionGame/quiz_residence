// Bundles @supabase/supabase-js (pinned in package.json) into one local ES module:
//   npm run build:vendor  →  assets/js/vendor/supabase.js   (committed; rerun after upgrading supabase-js)
// One same-origin file instead of ~20 module requests to cdn.jsdelivr.net on every page load.
// Realtime (websocket subscriptions) is never used by the trainer, so @supabase/realtime-js is replaced
// by a no-op stub: about a quarter of the library (realtime-js + phoenix, ~57 KB) stays out of the bundle.
// supabase-js only constructs RealtimeClient and calls setAuth() on it unless you open channels.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outfile = path.join(ROOT, 'assets/js/vendor/supabase.js');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/@supabase/supabase-js/package.json'), 'utf8'));

const REALTIME_STUB = `
export class RealtimeClient {
  constructor() { this.channels = []; }
  setAuth() { return Promise.resolve(); }
  channel() { throw new Error('Supabase Realtime is not included in this build (scripts/build_vendor.mjs)'); }
  getChannels() { return []; }
  removeChannel() { return Promise.resolve('ok'); }
  removeAllChannels() { return Promise.resolve([]); }
}`;
const noRealtime = {
  name: 'no-realtime',
  setup(b) {
    b.onResolve({ filter: /^@supabase\/realtime-js$/ }, () => ({ path: 'realtime-stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: REALTIME_STUB, loader: 'js' }));
  }
};

await build({
  stdin: { contents: "export { createClient } from '@supabase/supabase-js';", resolveDir: ROOT, sourcefile: 'supabase-entry.js' },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  legalComments: 'none',
  banner: { js: `/*! @supabase/supabase-js ${version} without Realtime — bundled by scripts/build_vendor.mjs (MIT, https://github.com/supabase/supabase-js) */` },
  plugins: [noRealtime],
  outfile
});
console.log(`assets/js/vendor/supabase.js — supabase-js ${version}, ${Math.round(fs.statSync(outfile).size / 1024)} KB`);
