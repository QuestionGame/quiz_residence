// Writes <link rel="modulepreload"> tags for every module a page imports (statically, at any depth),
// so the browser fetches the whole module graph in parallel instead of one import level at a time.
//   node scripts/module_preloads.mjs   (also run automatically by `npm run dev`)
// The tags live between <!-- modulepreload:start --> and <!-- modulepreload:end --> in each page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = {
  'index.html': 'assets/js/main.js', 'bar.html': 'assets/js/main.js', 'cocktails.html': 'assets/js/main.js', 'menu.html': 'assets/js/main.js',
  'profile.html': 'assets/js/profile.js', 'admin.html': 'assets/js/admin/main.js'
};
// login.html is left out on purpose: its form is plain HTML and the JS is only needed on submit, so preloading
// the ~40 KB Supabase bundle there only competed with the CSS (first paint 744 ms without vs 856 ms with).
// Static imports only (`import … from './x.js'`, `export … from`); dynamic import() stays lazy on purpose.
const STATIC_IMPORT = /^\s*(?:import|export)\s[^'"`;]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|^\s*import\s*['"](\.{1,2}\/[^'"]+)['"]/gm;

function graph(entry) {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const match of source.matchAll(STATIC_IMPORT)) {
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1] || match[2])));
    }
  };
  visit(entry);
  seen.delete(entry); // the entry is already loaded by its <script type="module">
  // Largest first: the browser starts the longest downloads earliest.
  return [...seen].sort((a, b) => fs.statSync(path.join(ROOT, b)).size - fs.statSync(path.join(ROOT, a)).size);
}

export function updateModulePreloads({ quiet = false } = {}) {
  let changed = 0;
  for (const [page, entry] of Object.entries(PAGES)) {
    const file = path.join(ROOT, page);
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const block = `<!-- modulepreload:start -->\n${graph(entry).map(m => `  <link rel="modulepreload" href="./${m}">`).join('\n')}\n  <!-- modulepreload:end -->`;
    const updated = /<!-- modulepreload:start -->[\s\S]*?<!-- modulepreload:end -->/.test(html)
      ? html.replace(/<!-- modulepreload:start -->[\s\S]*?<!-- modulepreload:end -->/, block)
      : html.replace(`<script type="module" src="./${entry}"></script>`, `${block}\n  <script type="module" src="./${entry}"></script>`);
    if (updated === html) continue;
    if (!updated.includes('modulepreload:start')) throw new Error(`${page}: no <script type="module" src="./${entry}"> to attach preloads to`);
    fs.writeFileSync(file, updated);
    changed++;
  }
  if (!quiet || changed) console.log(`modulepreload: ${changed} page(s) updated`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) updateModulePreloads();
