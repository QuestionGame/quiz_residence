// "Синхронізація з ChoiceQR" (admin only).
//   POST { apply: false } → report what would change (nothing is written)
//   POST { apply: true }  → write new prices / volumes / descriptions, upload changed photos to Storage, return the report
//   POST { photoFor: { page, id } } → copy that item's ChoiceQR photo to Storage now (used right after saving an item)
// The menu itself (names, composition, allergens, quiz answers) is edited in the admin panel; this only
// refreshes prices, portion sizes, menu descriptions and photos of items linked to a ChoiceQR dish
// (menu_items.choiceqr_name) — wines included (their sommelier notes are never changed).
import { createHash } from 'node:crypto';
import { HttpError, adminClient, handle, readJson, requireAdmin } from '../lib/server.mjs';
import { choiceqrKey, cleanDescription, fetchChoiceqrMenu, formatPrice, formatVolume, isPricePerHundred, linkDishes, unlinkedTwin } from '../lib/choiceqr.mjs';

export const config = { maxDuration: 60 };

const BUCKET = 'menu-images';
// ChoiceQR sections that the trainer covers; dishes there without a trainer item are reported as new.
const TRACKED_SECTIONS = ['ВИНО', 'БАР', 'КОКТЕЙЛІ', 'НА СНІДАНОК', 'ПІЦА', 'НА ОБІД ТА ВЕЧЕРЮ'];
// Portion sizes come from ChoiceQR for drinks; kitchen weights come from the kitchen spec.
const VOLUME_PAGES = new Set(['bar', 'cocktails']);
// The ChoiceQR description goes to `notes` ("Опис з меню"). Wine keeps its sommelier notes in a separate
// field (`tastingNotes`, "Шпаргалка сомельє"), which the sync never touches.
const DESCRIPTION_PAGES = new Set(['wine', 'bar', 'cocktails', 'menu']);
// Photos taken from ChoiceQR: same sizes as the rest of the project (originals up to 1024 px, catalog thumbnails 480 px).
const PHOTO_MAX_SIDE = 1024;
const THUMB_WIDTH = 480;
// «Застосувати» must finish inside the function's time limit (maxDuration above), or Vercel cuts it off mid-way.
// Photos are the slow part (download → resize → two uploads): several are processed at once, each item is saved as
// soon as it is done, and no new photo starts after the budget — the rest is reported as photosLeft and the admin
// panel calls «Застосувати» again for them.
const APPLY_BUDGET_MS = 40_000;
const PARALLEL = 6;
const PRICE_AMOUNT = /\d(?:[\d\s]*\d)?(?=\s*₴)/; // "2 900 ₴ (750 мл)" → "2 900" (ends with a digit: the space before ₴ stays)

/* The new price text, or null when nothing changes.
   Wine prices are written by hand in several forms ("250 ₴ (100 мл)", "Від 140 ₴", "2 900 ₴ (750 мл)"),
   so for wine only the amount is replaced and the rest of the wording is kept. */
export function priceUpdate(page, current, source) {
  const perHundred = isPricePerHundred(source.description);
  const price = formatPrice(source.price, perHundred);
  if (!price) return null; // several prices in ChoiceQR (glass / bottle): nothing to compare with
  if (page !== 'wine') return price === current ? null : price;
  const amount = formatPrice(source.price).replace(/\s*₴$/, '');
  if (!current) {
    const volume = formatVolume(source.volume).replace(/ г$/, ' мл'); // wine portions are millilitres
    return /\d/.test(volume) ? `${price} (${volume})` : price;
  }
  const next = PRICE_AMOUNT.test(current) ? current.replace(PRICE_AMOUNT, amount) : current;
  return next === current ? null : next;
}

/* Downloads a ChoiceQR photo into Storage: the photo (≤1024 px) and its catalog thumbnail (480 px wide), both WebP.
   If the image library is unavailable, the original file is stored as is, without a thumbnail. */
async function uploadPhoto(db, page, id, url) {
  const response = await fetch(url);
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !type.startsWith('image/')) throw new Error(`фото не завантажилось (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 10);
  const put = async (path, body, contentType) => {
    const { error } = await db.storage.from(BUCKET).upload(path, body, { contentType, upsert: true });
    if (error) throw new Error(error.message);
    return db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  };
  const sharp = await import('sharp').then(m => m.default, () => null);
  if (!sharp) {
    const extension = type.includes('png') ? 'png' : type.includes('jpeg') ? 'jpg' : 'webp';
    return { image: await put(`${page}/${id}-${hash}.${extension}`, bytes, type), thumb: null };
  }
  const [full, small] = await Promise.all([
    sharp(bytes).resize({ width: PHOTO_MAX_SIDE, height: PHOTO_MAX_SIDE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
    sharp(bytes).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 72 }).toBuffer()
  ]);
  const [image, thumb] = await Promise.all([
    put(`${page}/${id}-${hash}.webp`, full, 'image/webp'),
    put(`${page}/${id}-${hash}.thumb.webp`, small, 'image/webp')
  ]);
  return { image, thumb };
}

async function loadChoiceqrMenu() {
  try {
    return await fetchChoiceqrMenu();
  } catch (error) {
    throw new HttpError(502, `ChoiceQR недоступний: ${error.message}`);
  }
}

/* Runs worker(item) for every item, at most `limit` at a time. */
async function eachLimit(list, limit, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) await worker(list[next++]);
  }));
}

const pageOfSection = section => ({ 'ВИНО': 'wine', 'БАР': 'bar', 'КОКТЕЙЛІ': 'cocktails' })[choiceqrKey(section)] || 'menu';

async function linkedRows(db) {
  const { data, error } = await db.from('menu_items')
    .select('page, id, name, data, choiceqr_name').order('page').order('sort_order');
  if (error) throw new Error(error.message);
  return data;
}

/* POST { photoFor: { page, id } }: right after an item is saved with a ChoiceQR link (e.g. «Створити позицію»),
   copies its ChoiceQR photo to Storage at once instead of waiting for the next «Застосувати».
   The photo is looked up by the item's own choiceqr_name, so the browser never chooses the URL. */
async function importPhoto(db, { page, id } = {}) {
  if (typeof page !== 'string' || typeof id !== 'string') throw new HttpError(400, 'Не вказано позицію');
  const [dishes, rows] = await Promise.all([loadChoiceqrMenu(), linkedRows(db)]);
  const row = rows.find(r => r.page === page && r.id === id);
  if (!row) throw new HttpError(404, 'Позицію не знайдено');
  if (!row.choiceqr_name) throw new HttpError(400, 'Позиція не прив’язана до ChoiceQR');

  const source = linkDishes(rows.filter(r => r.choiceqr_name), dishes).get(row);
  if (!source) throw new HttpError(404, `У ChoiceQR немає страви «${row.choiceqr_name}»`);
  if (!source.photo) return { image: row.data.image || null };
  if (source.photo === row.data.choiceqrPhoto) return { image: row.data.image };

  let image, thumb;
  try {
    ({ image, thumb } = await uploadPhoto(db, row.page, row.id, source.photo));
  } catch (uploadError) {
    throw new HttpError(502, uploadError.message);
  }
  const data = { ...row.data, image, choiceqrPhoto: source.photo };
  if (thumb) data.thumb = thumb; else delete data.thumb; // never keep the previous photo's thumbnail
  const { error: updateError } = await db.from('menu_items')
    .update({ data })
    .eq('page', row.page).eq('id', row.id);
  if (updateError) throw new Error(updateError.message);
  return { image };
}

/* Text changes (price, portion, menu description) of one linked item → { data, changed }; fills the report. */
function textChanges(row, source, report) {
  const data = { ...row.data };
  let changed = false;
  const priceField = row.page === 'wine' ? 'priceHint' : 'price';
  const price = priceUpdate(row.page, data[priceField], source);
  if (price) {
    report.prices.push({ page: row.page, id: row.id, name: row.name, from: data[priceField] || '—', to: price });
    data[priceField] = price;
    changed = true;
  }
  if (VOLUME_PAGES.has(row.page)) {
    const volume = isPricePerHundred(source.description) ? '' : formatVolume(source.volume);
    if (volume && volume !== data.volume) {
      report.volumes.push({ page: row.page, id: row.id, name: row.name, from: data.volume || '—', to: volume });
      data.volume = volume;
      changed = true;
    }
  }
  if (DESCRIPTION_PAGES.has(row.page)) {
    // An empty ChoiceQR description never wipes ours (some items have a description written by hand).
    const description = cleanDescription(source.description);
    if (description && description !== data.notes) {
      report.descriptions.push({ page: row.page, id: row.id, name: row.name, from: data.notes || '—', to: description });
      data.notes = description;
      changed = true;
    }
  }
  return { data, changed };
}

async function sync(req) {
  const deadline = Date.now() + APPLY_BUDGET_MS;
  await requireAdmin(req);
  const { apply = false, photoFor } = await readJson(req);
  const db = adminClient();
  if (photoFor) return importPhoto(db, photoFor);

  const [choiceqrItems, allRows, ignoredResult] = await Promise.all([
    loadChoiceqrMenu(),
    linkedRows(db),
    db.from('choiceqr_ignored').select('key, name, section, category').order('name')
  ]);
  if (ignoredResult.error) throw new Error(ignoredResult.error.message);
  const rows = allRows.filter(row => row.choiceqr_name);
  const links = linkDishes(rows, choiceqrItems);

  const report = { applied: Boolean(apply), checked: rows.length, prices: [], volumes: [], descriptions: [], photos: [], photosLeft: 0, missing: [], fresh: [], ignored: ignoredResult.data, errors: [] };
  const work = [];
  for (const row of rows) {
    const source = links.get(row);
    if (!source) {
      report.missing.push({ page: row.page, id: row.id, name: row.name, choiceqrName: row.choiceqr_name, image: row.data.image || '', thumb: row.data.thumb || '' });
      continue;
    }
    const { data, changed } = textChanges(row, source, report);
    const photo = source.photo && source.photo !== data.choiceqrPhoto ? source.photo : null;
    if (photo) report.photos.push({ page: row.page, id: row.id, name: row.name, url: photo });
    if (changed || photo) work.push({ row, data, changed, photo });
  }

  // New ChoiceQR dishes, minus the ones the admin marked «Не додавати в тренажер» (table choiceqr_ignored).
  // A dish that looks like an existing item without a ChoiceQR link comes with that item (`twin`): the admin
  // links it instead of creating the same position twice.
  const ignored = new Set(report.ignored.map(row => row.key));
  const tracked = new Set(TRACKED_SECTIONS);
  const linked = new Set(links.values());
  const unlinked = allRows.filter(row => !row.choiceqr_name);
  report.fresh = choiceqrItems
    .filter(item => tracked.has(choiceqrKey(item.section)) && !linked.has(item))
    .map(item => {
      // Price, portion and description are sent too: «Створити позицію» pre-fills the new item's form with them.
      const perHundred = isPricePerHundred(item.description);
      const twin = unlinkedTwin(item, pageOfSection(item.section), unlinked);
      return {
        key: `${choiceqrKey(item.category)}|${choiceqrKey(item.name)}`,
        section: item.section,
        category: item.category,
        name: item.name,
        price: formatPrice(item.price, perHundred),
        volume: perHundred ? '' : formatVolume(item.volume),
        description: cleanDescription(item.description),
        photo: item.photo || '',
        twin: twin ? { page: twin.page, id: twin.id, name: twin.name } : null
      };
    })
    .filter(item => !ignored.has(item.key));

  if (!apply) return report;

  let photosStarted = 0;
  await eachLimit(work, PARALLEL, async ({ row, data, changed, photo }) => {
    // The first batch always goes, so every call makes progress even when ChoiceQR itself was slow to load.
    if (photo && photosStarted >= PARALLEL && Date.now() > deadline) {
      report.photosLeft++;
      photo = null;
    }
    if (photo) photosStarted++;
    if (photo) {
      try {
        const { image, thumb } = await uploadPhoto(db, row.page, row.id, photo);
        data.image = image;
        if (thumb) data.thumb = thumb; else delete data.thumb; // never keep the previous photo's thumbnail
        data.choiceqrPhoto = photo;
        changed = true;
      } catch (uploadError) {
        report.errors.push(`${row.name}: ${uploadError.message}`);
      }
    }
    if (!changed) return;
    const { error: updateError } = await db.from('menu_items').update({ data }).eq('page', row.page).eq('id', row.id);
    if (updateError) report.errors.push(`${row.name}: ${updateError.message}`);
  });
  return report;
}

export default handle({ POST: sync });
