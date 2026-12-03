// Catalog thumbnails: assets/img/<section>/<name>.webp → assets/img/<section>/thumb/<name>.webp (480 px wide).
//   npm run build:thumbs   (committed output; only missing or outdated thumbnails are rebuilt)
// Catalog cards show photos at ~100–122 CSS px, i.e. up to ~410 device px on 3x phones, so the 800–1024 px
// originals are 3–5x more than needed there. The item card and the quiz keep using the originals.
// Photos uploaded in the admin panel get their thumbnail at upload time (assets/js/admin/items.js).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMG = path.join(ROOT, 'assets/img');
export const THUMB_WIDTH = 480;

let built = 0, kept = 0, before = 0, after = 0;
for (const section of fs.readdirSync(IMG, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)) {
  const dir = path.join(IMG, section);
  const thumbs = path.join(dir, 'thumb');
  fs.mkdirSync(thumbs, { recursive: true });
  const sources = new Set(fs.readdirSync(dir).filter(f => f.endsWith('.webp')));
  for (const file of sources) {
    const src = path.join(dir, file);
    const out = path.join(thumbs, file);
    before += fs.statSync(src).size;
    if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) { kept++; after += fs.statSync(out).size; continue; }
    await sharp(src).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 72, effort: 6 }).toFile(out);
    after += fs.statSync(out).size;
    built++;
  }
  // Thumbnails whose original was deleted
  for (const stale of fs.readdirSync(thumbs).filter(f => !sources.has(f))) fs.rmSync(path.join(thumbs, stale));
}
console.log(`thumbnails: ${built} built, ${kept} up to date — originals ${Math.round(before / 1024)} KB → thumbnails ${Math.round(after / 1024)} KB`);
