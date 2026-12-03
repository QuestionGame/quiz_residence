/* Small shared helpers. */
import { CONFIG } from './context.js';
import { thumbOf } from './images.js';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

/* Unbiased Fisher–Yates shuffle (in place) */
export function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

export const unique = values => [...new Set(values.filter(Boolean))];

export function formatItemCount(count) {
  const mod100 = count % 100;
  const mod10 = count % 10;
  const noun = mod100 >= 11 && mod100 <= 14
    ? 'позицій'
    : mod10 === 1
      ? 'позиція'
      : mod10 >= 2 && mod10 <= 4
        ? 'позиції'
        : 'позицій';
  return `${count} ${noun}`;
}

/* Item photo, or the page's emoji placeholder when there is no photo. */
/* <img> for an item. size 'thumb' → the catalog-size copy (falls back to the original if it is missing).
   priority → the main photo of a screen (quiz, opened card): high fetch priority once it is shown. It stays
   lazy, so a photo inside a hidden section (the quiz while the catalog is open) is not downloaded at all. */
export function itemImage(item, className, placeholderClass, { size = 'full', priority = false } = {}) {
  if (item.image) {
    const thumb = size === 'thumb' ? thumbOf(item) : null;
    const src = thumb || item.image;
    const fallback = thumb ? ` data-full="${escapeHtml(item.image)}" onerror="this.onerror=null;this.src=this.dataset.full"` : '';
    const fetchPriority = priority ? ' fetchpriority="high"' : '';
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(item.name)}" class="${className}" loading="lazy"${fetchPriority} decoding="async"${fallback}>`;
  }
  return `<div class="${placeholderClass} flex items-center justify-center text-6xl opacity-60" aria-hidden="true">${CONFIG.placeholderIcon}</div>`;
}
