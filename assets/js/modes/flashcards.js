/* Catalog mode: searchable grid of item cards. A card opens the item sheet (item-sheet.js). */
import { CONFIG, groupOf, store } from '../core/context.js';
import { escapeHtml, formatItemCount, itemImage } from '../core/utils.js';

function renderCard(item) {
  const tags = [...new Set((CONFIG.cardTags ? CONFIG.cardTags(item) : []).filter(Boolean))].slice(0, 3);
  const image = item.image
    ? `<span class="menu-card-media">${itemImage(item, 'menu-card-image', 'menu-card-image', { size: 'thumb' })}<span class="menu-card-open" aria-hidden="true">↗</span></span>`
    : '';
  return `
    <button type="button" class="menu-card ${item.image ? 'has-image' : 'no-image'}" data-item-open="${escapeHtml(item.id)}" aria-haspopup="dialog" aria-label="Відкрити картку: ${escapeHtml(item.name)}">
      ${image}
      <span class="menu-card-content">
        <span class="menu-card-overline"><span>${escapeHtml(CONFIG.cardBadge(item) || CONFIG.text.subtitle)}</span><strong>${escapeHtml(CONFIG.cardCorner(item) || '')}</strong></span>
        <span class="menu-card-name">${escapeHtml(item.name)}</span>
        ${item.weight ? `<span class="menu-card-weight">${escapeHtml(item.weight)}</span>` : ''}
        <span class="menu-card-tags">${tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</span>
      </span>
    </button>`;
}

/* The cards are built once per page load; search, category chips and switching back to the catalog only
   show / hide them. Rebuilding the grid on every keystroke recreated every <img> (re-decoding the photos)
   and laid out the whole grid again — noticeable with the 94 kitchen dishes on a phone. */
let builtFor = null;

function buildGrid(container) {
  container.innerHTML = `${store.items.map(renderCard).join('')}
    <div id="flashcardsEmpty" class="col-span-full py-16 text-center text-slate-500" hidden>
      <span class="text-3xl block mb-2">🔍</span>
      <p>За вашим запитом нічого не знайдено</p>
    </div>`;
  builtFor = store.items;
}

export function renderFlashcards() {
  const container = document.getElementById('flashcardsGrid');
  if (builtFor !== store.items) buildGrid(container);
  const search = (document.getElementById('flashcardSearch').value || "").toLowerCase().trim();
  const filter = document.getElementById('flashcardCategoryFilter').value;

  const visible = new Set(store.items.filter(item => {
    const matchesCategory = filter === 'ALL' || groupOf(item) === filter;
    const matchesSearch = !search ||
      CONFIG.searchFields.some(field => String(item[field] || '').toLowerCase().includes(search));
    return matchesCategory && matchesSearch;
  }).map(item => item.id));
  for (const card of container.querySelectorAll('[data-item-open]')) card.hidden = !visible.has(card.dataset.itemOpen);
  container.querySelector('#flashcardsEmpty').hidden = visible.size > 0;
  // The tab badge always shows the total; the heading shows how many match the search / filter.
  document.getElementById('flashcardResultCount').textContent = formatItemCount(visible.size);
}
