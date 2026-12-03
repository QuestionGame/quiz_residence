// Self-hosted fonts: downloads the Google Fonts files once and writes assets/css/fonts.css + assets/fonts/*.woff2.
//   npm run build:fonts   (committed output; rerun only to change families or weights)
// Same files and unicode-range split as fonts.googleapis.com, so the browser still downloads only the scripts
// (Latin / Cyrillic …) a page actually uses — but from our own origin, without a render-blocking third-party CSS.
// Fonts: Cinzel and Plus Jakarta Sans, SIL Open Font License 1.1.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL_ = 'https://fonts.googleapis.com/css2?family=Cinzel:wght@600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap';
// A current browser user agent makes Google answer with woff2 files split by unicode-range.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const FONT_DIR = path.join(ROOT, 'assets/fonts');

const css = await (await fetch(URL_, { headers: { 'User-Agent': UA } })).text();
fs.rmSync(FONT_DIR, { recursive: true, force: true });
fs.mkdirSync(FONT_DIR, { recursive: true });

let out = '/* Self-hosted Google Fonts (scripts/fetch_fonts.mjs). Cinzel, Plus Jakarta Sans — SIL OFL 1.1. */\n';
let count = 0;
for (const block of css.match(/\/\*[^*]*\*\/\s*@font-face\s*\{[^}]*\}/g) || []) {
  const subset = block.match(/\/\*\s*([^*]+?)\s*\*\//)[1].trim();
  const family = block.match(/font-family:\s*'([^']+)'/)[1];
  const src = block.match(/url\((https:[^)]+\.woff2)\)/)[1];
  // Variable fonts: Google serves the same file for every weight. Naming by content hash gives identical files
  // one URL (downloaded once) and lets them be cached for a long time.
  const bytes = Buffer.from(await (await fetch(src)).arrayBuffer());
  const hash = crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 8);
  const file = `${family.toLowerCase().replace(/\s+/g, '-')}-${subset}-${hash}.woff2`;
  fs.writeFileSync(path.join(FONT_DIR, file), bytes);
  out += block.replace(src, `../fonts/${file}`).replace(/\/\*[^*]*\*\/\s*/, `/* ${subset} */\n`) + '\n';
  count++;
}
if (!count) throw new Error('No @font-face blocks in the Google Fonts answer');
fs.writeFileSync(path.join(ROOT, 'assets/css/fonts.css'), out);

const total = fs.readdirSync(FONT_DIR).reduce((s, f) => s + fs.statSync(path.join(FONT_DIR, f)).size, 0);
console.log(`assets/css/fonts.css: ${count} faces; assets/fonts: ${Math.round(total / 1024)} KB on disk (a page loads only the subsets it uses)`);
