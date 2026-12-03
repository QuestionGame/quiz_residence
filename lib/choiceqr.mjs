// ChoiceQR menu reader + price / volume formatting.
// Used by the admin "Синхронізація з ChoiceQR" tab (api/sync-choiceqr.js).
// Each ChoiceQR page embeds its menu data in a <script id="__NEXT_DATA__"> tag, which this reads.

export const CHOICEQR_URL = 'https://residence1.choiceqr.com';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

export const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
export const choiceqrKey = value => norm(value).toUpperCase();

/* ---------------------------------------------------------- formatting */

export function formatPrice(value, perHundred = false) {
  if (value == null || value === '') return '';
  const text = `${String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ₴`;
  return perHundred ? `${text} / 100 г` : text;
}

/* "450 g" / "50 ml" → "450 г" / "50 мл"; a value without a number ("g") → "". */
export function formatVolume(raw) {
  const text = norm(raw);
  if (!/\d/.test(text)) return '';
  return text.replace(/\bml\b/i, 'мл').replace(/\bg\b/i, 'г');
}

export const isPricePerHundred = description => /ціна (вказана )?за 100\s*г/i.test(String(description || ''));

/* Menu description as shown to guests, without the leading dash and the "* ціна за 100 г" price note. */
export function cleanDescription(text) {
  return norm(text)
    .replace(/^[-–—]\s*/, '')
    .replace(/\*\s*ціна вказана за 100\s*г\s*/i, '')
    .replace(/\*\s*ЦІНА ЗА 100\s*г\s*/i, '')
    .trim();
}

/* ------------------------------------------------------------- reading */

function asText(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['uk', 'ua', 'name', 'value', 'text']) {
      const text = asText(value[key]);
      if (text) return text;
    }
    return '';
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
}

function findImageUrl(value) {
  if (typeof value === 'string') return /^https?:\/\//.test(value) ? value : '';
  if (Array.isArray(value)) {
    for (const entry of value) { const url = findImageUrl(entry); if (url) return url; }
    return '';
  }
  if (value && typeof value === 'object') {
    for (const key of ['webp', 'url', 'thumbnail', 'medium', 'big', 'src']) {
      const url = key in value ? findImageUrl(value[key]) : '';
      if (url) return url;
    }
  }
  return '';
}

function imageOf(item) {
  for (const key of ['media', 'externalMedia', 'image', 'imageUrl']) {
    const url = key in item ? findImageUrl(item[key]) : '';
    if (url) return url;
  }
  return '';
}

/* ChoiceQR stores prices in kopecks. */
function priceOf(item) {
  let value = item.price;
  if (value == null && Array.isArray(item.prices) && item.prices.length) {
    value = typeof item.prices[0] === 'object' ? item.prices[0]?.price : item.prices[0];
  }
  if (value && typeof value === 'object') value = value.price ?? value.amount;
  const amount = Number(value) / 100;
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
}

async function fetchAppData(url, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      const match = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!match) throw new Error('__NEXT_DATA__ not found');
      const app = JSON.parse(match[1])?.props?.app;
      if (!app || typeof app !== 'object') throw new Error('props.app not found');
      return app;
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw new Error(`Не вдалося завантажити ${url}: ${lastError?.message}`);
}

/* All menu items of the public ChoiceQR menu:
   [{ section, category, name, price (UAH or null), volume (raw "450 g"), description, photo }] */
export async function fetchChoiceqrMenu(url = CHOICEQR_URL) {
  const origin = new URL(url).origin;
  const sections = (await fetchAppData(url)).sections;
  if (!Array.isArray(sections) || !sections.length) throw new Error('У ChoiceQR не знайдено розділів меню');

  const pages = await Promise.all(sections
    .filter(section => section && asText(section.hurl))
    .map(async section => ({ section, app: await fetchAppData(`${origin}/${asText(section.hurl).replace(/^\//, '')}`) })));

  const items = [];
  const seen = new Set();
  for (const { section, app } of pages) {
    const sectionName = asText(section.name) || 'Без назви';
    const categories = new Map((app.categories || []).filter(c => c?._id).map(c => [String(c._id), asText(c.name)]));
    for (const item of app.menu || []) {
      if (!item || typeof item !== 'object') continue;
      const uniqueKey = `${asText(section.hurl)}:${asText(item._id)}`;
      if (item._id && seen.has(uniqueKey)) continue;
      seen.add(uniqueKey);
      items.push({
        section: sectionName,
        category: categories.get(String(item.category ?? '')) || sectionName,
        name: asText(item.name),
        price: priceOf(item),
        volume: [asText(item.weight), asText(item.weightType)].filter(Boolean).join(' '),
        description: asText(item.description),
        photo: imageOf(item)
      });
    }
  }
  return items;
}

/* ------------------------------------------------------------ matching */

// Cyrillic letters that look like Latin ones. ChoiceQR names mix them ("СABERNET…" starts with a Cyrillic С),
// so a link typed by hand with the Latin letter would otherwise never match.
const LOOKALIKES = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', І: 'I' };

/* Comparison key for names: case, look-alike letters, apostrophe variants and spacing around punctuation don't matter.
   Only for comparing — stored keys (choiceqr_name, choiceqr_ignored.key) stay in choiceqrKey form. */
export const matchKey = value => choiceqrKey(value)
  .replace(/[ʼ’‘`´]/g, "'")
  .replace(/\s*([,./&|()-])\s*/g, '$1')
  .replace(/[АВЕКМНОРСТХІ]/g, letter => LOOKALIKES[letter]);

const firstWordStem = value => (matchKey(value).match(/[A-ZА-ЯЇЄҐ0-9]+/) || [''])[0].slice(0, 5);
const itemCategory = row => row.data?.category || row.data?.group || '';
const sameCategory = (row, dish) => {
  const stem = firstWordStem(itemCategory(row));
  return Boolean(stem) && stem === firstWordStem(dish.category);
};

/* Which ChoiceQR dish each trainer item is linked to → Map(row → dish); rows without a match are absent.
   choiceqr_name is "CATEGORY|NAME" (links made in the admin panel) or a bare "NAME" (older or hand-typed links).
   ChoiceQR has different dishes with the same name (NO LIMITE Б/А white and red, MOJITO classic and alcohol-free,
   PIZZA / MINI PIZZA ПЕПЕРОНІ), so a bare name — or a "CATEGORY|NAME" whose category was renamed in ChoiceQR —
   takes a dish no other item is linked to, preferring the one in the item's own category. */
export function linkDishes(rows, dishes) {
  const byKey = new Map();
  const byName = new Map();
  for (const dish of dishes) {
    const name = matchKey(dish.name);
    byKey.set(`${matchKey(dish.category)}|${name}`, dish);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(dish);
  }
  const links = new Map();
  const taken = new Set();
  for (const row of rows) {
    const dish = byKey.get(matchKey(row.choiceqr_name));
    if (dish) { links.set(row, dish); taken.add(dish); }
  }
  for (const row of rows) {
    if (links.has(row)) continue;
    const key = matchKey(row.choiceqr_name);
    const all = byName.get(key.slice(key.lastIndexOf('|') + 1)) || [];
    const free = all.filter(dish => !taken.has(dish));
    const pool = free.length ? free : all;
    const dish = pool.find(candidate => sameCategory(row, candidate)) || pool[0];
    if (dish) { links.set(row, dish); taken.add(dish); }
  }
  return links;
}

/* A new ChoiceQR dish that is most likely an item already in the trainer but not linked to ChoiceQR
   (same section, same name up to case / look-alike letters / a trailing remark like "(біле)") → that row, or null.
   Prevents creating the same wine or cocktail a second time. */
const nameKey = value => matchKey(value).replace(/[^A-ZА-ЯЇЄҐ0-9]+/g, '');
export function unlinkedTwin(dish, page, unlinkedRows) {
  const dishName = nameKey(dish.name);
  if (dishName.length < 4) return null;
  const twins = unlinkedRows.filter(row => {
    if (row.page !== page) return false;
    const name = nameKey(row.data?.name || row.name);
    return name === dishName || (Math.min(name.length, dishName.length) >= 10 && (name.startsWith(dishName) || dishName.startsWith(name)));
  });
  return twins.find(row => sameCategory(row, dish)) || twins[0] || null;
}
