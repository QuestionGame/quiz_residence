/* Shared mobile-first header and persistent primary navigation. */
import { PAGE_LINKS } from '../core/pages.js';
import { PAGE_ID, TEXT } from '../core/context.js';
import { escapeHtml } from '../core/utils.js';
import { renderAccountButton } from './account.js';

export const TAB_ACTIVE = 'mode-tab is-active';
export const TAB_IDLE = 'mode-tab';

const SECTION_LABEL = PAGE_LINKS.find(link => link.id === PAGE_ID)?.label || '';

/* The header is fixed; #headerSpacer keeps its expanded height in the page flow, so collapsing it while
   scrolling never shifts the content underneath. */
export function renderHeader() {
  return `
  <header id="siteHeader" class="residence-header">
    <div class="residence-header-main">
      <a class="residence-brand" href="./index.html" aria-label="Residence — головна">
        <span class="residence-monogram" aria-hidden="true">R</span>
        <span class="residence-brand-copy">
          <span class="residence-eyebrow">STAFF EDITION</span>
          <span class="residence-brand-title">Residence</span>
          <span class="residence-brand-subtitle"><span class="brand-subtitle-full">${escapeHtml(TEXT.subtitle)}</span><span class="brand-subtitle-short">${escapeHtml(SECTION_LABEL)}</span></span>
        </span>
      </a>
      <div class="residence-status">
        <span class="status-group">
          <span class="status-item status-streak" title="Серія відповідей"><span aria-hidden="true">✦</span><span id="streakCount">0</span></span>
          <span class="status-item" title="Точність"><span aria-hidden="true">◎</span><span id="accuracyPercent">100%</span></span>
        </span>
        <button id="soundToggleBtn" class="sound-button" type="button" data-action="toggleSound" title="Увімкнути або вимкнути звук" aria-label="Увімкнути або вимкнути звук"><span data-sound-icon>♪</span></button>
        ${renderAccountButton()}
      </div>
    </div>

    <nav class="mode-nav" aria-label="Режим сторінки">
      <button type="button" data-mode="flashcards" id="tabFlashcards" class="${TAB_ACTIVE}" aria-pressed="true"><span>Каталог</span><span class="mode-count" id="flashcardCountBadge">0</span></button>
      <button type="button" data-mode="mistakes" id="tabMistakes" class="${TAB_IDLE}" aria-pressed="false"><span>Помилки</span><span class="mode-count" id="mistakeCountBadge">0</span></button>
    </nav>

    <div class="residence-search-area">
      <label class="search-field" for="flashcardSearch">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"></circle><path d="m16 16 4.2 4.2"></path></svg>
        <input id="flashcardSearch" data-input-action="renderFlashcards" type="search" enterkeyhint="search" placeholder="${escapeHtml(TEXT.searchPlaceholder.replace(/^🔍\s*/, ''))}" autocomplete="off" />
        <kbd class="search-shortcut" aria-hidden="true">⌕</kbd>
      </label>
    </div>

    <div class="residence-chips-area">
      <div id="categoryChips" class="category-chips no-scrollbar" role="toolbar" aria-label="Швидкі фільтри"></div>
    </div>
  </header>
  <div id="headerSpacer" class="header-spacer" aria-hidden="true"></div>`;
}

/* Slides the header up (brand row and the Каталог / Помилки switch leave the screen; search and chips stay)
   while scrolling down, and back on a short scroll up or near the top of the page.
   Cheap by design: the scroll handler only reads scrollY and flips one attribute when the state changes;
   the header keeps its height, so nothing is laid out again (see .residence-header in styles.css). */
export function bindHeaderScroll() {
  const header = document.getElementById('siteHeader');
  const spacer = document.getElementById('headerSpacer');
  const searchArea = header.querySelector('.residence-search-area');
  const TOP_GAP = 8;          // px kept above the search field in the compact state
  const COLLAPSE_AFTER = 140; // px from the top before the header may collapse
  const DOWN_DISTANCE = 12;   // continuous scroll down needed to collapse
  const UP_DISTANCE = 56;     // continuous scroll up needed to expand

  let compact = false;
  let lastY = Math.max(0, window.scrollY);
  let travelled = 0;
  let ticking = false;

  // Header size changes only on resize, font load or when the chips appear — not while scrolling.
  const measure = () => {
    spacer.style.height = `${header.offsetHeight}px`;
    header.style.setProperty('--header-collapse', `${Math.max(0, searchArea.offsetTop - TOP_GAP)}px`);
  };

  const setCompact = next => {
    if (next === compact) return;
    compact = next;
    header.toggleAttribute('data-compact', compact);
  };

  const update = () => {
    ticking = false;
    const y = Math.max(0, window.scrollY);
    const delta = y - lastY;
    lastY = y;
    if (y < 24) { travelled = 0; return setCompact(false); }
    if (delta === 0) return;
    if ((delta > 0) !== (travelled > 0)) travelled = 0; // direction changed
    travelled += delta;
    if (travelled > DOWN_DISTANCE && y > COLLAPSE_AFTER) setCompact(true);
    else if (travelled < -UP_DISTANCE) setCompact(false);
  };

  window.addEventListener('scroll', () => {
    if (ticking || document.body.classList.contains('sheet-is-open')) return;
    ticking = true;
    requestAnimationFrame(update);
  }, { passive: true });

  new ResizeObserver(measure).observe(header);
  measure();
}

/* Bottom navigation: the four sections with the quiz ("Тренажер") in the middle — Вино · Бар · Тренажер · Коктейлі · Кухня. */
export function renderBottomNavigation() {
  const link = item => `
        <a class="bottom-nav-item ${item.id === PAGE_ID ? 'is-current' : ''}" href="${item.href}" ${item.id === PAGE_ID ? 'aria-current="page"' : ''}>
          <span class="bottom-nav-icon" aria-hidden="true">${item.icon}</span><span>${item.label}</span>
        </a>`;
  const middle = Math.ceil(PAGE_LINKS.length / 2);
  return `
    <nav id="primaryBottomNav" class="bottom-navigation" aria-label="Основні розділи">
      ${PAGE_LINKS.slice(0, middle).map(link).join('')}
      <button class="bottom-nav-item trainer-nav-item" data-action="openTrainerPicker" data-trainer-tab type="button" aria-haspopup="dialog" aria-label="Обрати тренажер">
        <span class="bottom-nav-icon trainer-icon" aria-hidden="true">✦</span><span>Тренажер</span>
      </button>
      ${PAGE_LINKS.slice(middle).map(link).join('')}
    </nav>`;
}
