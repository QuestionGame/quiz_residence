// "Синхронізація з ChoiceQR" (admin only).
//   POST { apply: false } → report what would change (nothing is written)
//   POST { apply: true }  → write new prices / volumes / descriptions, upload changed photos to Storage, return the report
//   POST { photoFor: { page, id } } → copy that item's ChoiceQR photo to Storage now (used right after saving an item)
// The menu itself (names, composition, allergens, quiz answers) is edited in the admin panel; this only
// refreshes prices, portion sizes, menu descriptions and photos of items linked to a ChoiceQR dish
// (menu_items.choiceqr_name).
import { createHash } from 'node:crypto';
import { HttpError, adminClient, handle, readJson, requireAdmin } from '../lib/server.mjs';
import { choiceqrKey, cleanDescription, fetchChoiceqrMenu, formatPrice, formatVolume, indexChoiceqrItems, isPricePerHundred } from '../lib/choiceqr.mjs';

export const config = { maxDuration: 60 };

const BUCKET = 'menu-images';
// ChoiceQR sections that the trainer covers; dishes there without a trainer item are reported as new.
const TRACKED_SECTIONS = ['БАР', 'КОКТЕЙЛІ', 'НА СНІДАНОК', 'ПІЦА', 'НА ОБІД ТА ВЕЧЕРЮ'];
// Portion sizes come from ChoiceQR for drinks; kitchen weights come from the kitchen spec.
const VOLUME_PAGES = new Set(['bar', 'cocktails']);
// Sections whose item description is `notes` (wine has its own tasting notes and no ChoiceQR link).
const DESCRIPTION_PAGES = new Set(['bar', 'cocktails', 'menu']);

async function uploadPhoto(db, page, id, url) {
  const response = await fetch(url);
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !type.startsWith('image/')) throw new Error(`фото не завантажилось (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 10);
  const extension = type.includes('png') ? 'png' : type.includes('jpeg') ? 'jpg' : 'webp';
  const path = `${page}/${id}-${hash}.${extension}`;
  const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: true });
  if (error) throw new Error(error.message);
  return db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

async function loadChoiceqrMenu() {
  try {
    return await fetchChoiceqrMenu();
  } catch (error) {
    throw new HttpError(502, `ChoiceQR недоступний: ${error.message}`);
  }
}

/* POST { photoFor: { page, id } }: right after an item is saved with a ChoiceQR link (e.g. «Створити позицію»),
   copies its ChoiceQR photo to Storage at once instead of waiting for the next «Застосувати».
   The photo is looked up by the item's own choiceqr_name, so the browser never chooses the URL. */
async function importPhoto(db, { page, id } = {}) {
  if (typeof page !== 'string' || typeof id !== 'string') throw new HttpError(400, 'Не вказано позицію');
  const { data: row, error } = await db.from('menu_items')
    .select('page, id, data, choiceqr_name').eq('page', page).eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new HttpError(404, 'Позицію не знайдено');
  if (!row.choiceqr_name) throw new HttpError(400, 'Позиція не прив’язана до ChoiceQR');

  const source = indexChoiceqrItems(await loadChoiceqrMenu()).get(choiceqrKey(row.choiceqr_name));
  if (!source) throw new HttpError(404, `У ChoiceQR немає страви «${row.choiceqr_name}»`);
  if (!source.photo) return { image: row.data.image || null };
  if (source.photo === row.data.choiceqrPhoto) return { image: row.data.image };

  let image;
  try {
    image = await uploadPhoto(db, row.page, row.id, source.photo);
  } catch (uploadError) {
    throw new HttpError(502, uploadError.message);
  }
  const { error: updateError } = await db.from('menu_items')
    .update({ data: { ...row.data, image, choiceqrPhoto: source.photo } })
    .eq('page', row.page).eq('id', row.id);
  if (updateError) throw new Error(updateError.message);
  return { image };
}

async function sync(req) {
  await requireAdmin(req);
  const { apply = false, photoFor } = await readJson(req);
  const db = adminClient();
  if (photoFor) return importPhoto(db, photoFor);

  const choiceqrItems = await loadChoiceqrMenu();
  const index = indexChoiceqrItems(choiceqrItems);

  const { data: rows, error } = await db.from('menu_items')
    .select('page, id, name, data, choiceqr_name')
    .not('choiceqr_name', 'is', null);
  if (error) throw new Error(error.message);

  const report = { applied: Boolean(apply), checked: rows.length, prices: [], volumes: [], descriptions: [], photos: [], missing: [], fresh: [], ignored: [], errors: [] };
  const linked = new Set();
  const updates = [];

  for (const row of rows) {
    const source = index.get(choiceqrKey(row.choiceqr_name));
    if (!source) {
      report.missing.push({ page: row.page, id: row.id, name: row.name, choiceqrName: row.choiceqr_name, image: row.data.image || '' });
      continue;
    }
    linked.add(source);
    const data = { ...row.data };
    let changed = false;

    const price = formatPrice(source.price, isPricePerHundred(source.description));
    if (price && price !== data.price) {
      report.prices.push({ page: row.page, id: row.id, name: row.name, from: data.price || '—', to: price });
      data.price = price;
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
    if (source.photo && source.photo !== data.choiceqrPhoto) {
      report.photos.push({ page: row.page, id: row.id, name: row.name, url: source.photo });
      if (apply) {
        try {
          data.image = await uploadPhoto(db, row.page, row.id, source.photo);
          data.choiceqrPhoto = source.photo;
          changed = true;
        } catch (uploadError) {
          report.errors.push(`${row.name}: ${uploadError.message}`);
        }
      }
    }
    if (changed) updates.push({ page: row.page, id: row.id, data });
  }

  // New ChoiceQR dishes, minus the ones the admin marked «Не додавати в тренажер» (table choiceqr_ignored).
  const { data: ignoredRows, error: ignoredError } = await db.from('choiceqr_ignored').select('key, name, section, category').order('name');
  if (ignoredError) throw new Error(ignoredError.message);
  report.ignored = ignoredRows;
  const ignored = new Set(ignoredRows.map(row => row.key));
  const tracked = new Set(TRACKED_SECTIONS);
  report.fresh = choiceqrItems
    .filter(item => tracked.has(choiceqrKey(item.section)) && !linked.has(item))
    .map(item => {
      // Price, portion and description are sent too: «Створити позицію» pre-fills the new item's form with them.
      const perHundred = isPricePerHundred(item.description);
      return {
        key: `${choiceqrKey(item.category)}|${choiceqrKey(item.name)}`,
        section: item.section,
        category: item.category,
        name: item.name,
        price: formatPrice(item.price, perHundred),
        volume: perHundred ? '' : formatVolume(item.volume),
        description: cleanDescription(item.description),
        photo: item.photo || ''
      };
    })
    .filter(item => !ignored.has(item.key));

  if (apply) {
    for (const update of updates) {
      const { error: updateError } = await db.from('menu_items').update({ data: update.data }).eq('page', update.page).eq('id', update.id);
      if (updateError) report.errors.push(`${update.data.name}: ${updateError.message}`);
    }
  }
  return report;
}

export default handle({ POST: sync });
