/* Entry point: renders the page, wires up events and loads the page's data.
   Loaded from every HTML page as <script type="module" src="./assets/js/main.js">. */
import { PAGE_ID, state, store } from './core/context.js';
import { getViewer, loginHref } from './core/auth.js';
import { loadItems } from './core/data.js';
import { sound } from './core/sound.js';
import { applyStats, fetchStats, resetMistakes } from './core/storage.js';
import { renderLayout } from './ui/layout.js';
import { TAB_ACTIVE, TAB_IDLE, bindHeaderScroll } from './ui/header.js';
import { checkQuizAnswer, endQuizIfStarted, initQuiz, nextQuizItem, prevQuizItem, renderCategoryFilters, restartQuiz, resumeOrRestartQuiz, setMistakeMode, startQuizForItem } from './modes/quiz.js';
import { updateStatsUI } from './modes/stats.js';
import { renderFlashcards } from './modes/flashcards.js';
import { renderMistakesList } from './modes/mistakes.js';
import { bindItemSheet, closeItemSheet, openItemSheet } from './ui/item-sheet.js';
import { QUIZ_HASH, bindTrainerPicker, closeTrainerPicker, openTrainerPicker } from './ui/trainer-picker.js';
import { bindAccount, closeAccount, openAccount, signOut } from './ui/account.js';

/* ------------------------------------------------------- mode switching */

/* The quiz has no top tab: it is opened by "Тренажер" in the bottom navigation. */
const TABS = [
  { id: 'tabFlashcards', section: 'flashcardsSection', mode: 'flashcards' },
  { id: null, section: 'quizSection', mode: 'quiz' },
  { id: 'tabMistakes', section: 'mistakesSection', mode: 'mistakes' }
];

let currentMode = 'flashcards';

export function switchMode(newMode, playSound = true) {
  if (playSound) sound.playClick();
  if (currentMode === 'quiz' && newMode !== 'quiz') endQuizIfStarted(); // leaving the test ends it
  currentMode = newMode;
  TABS.forEach(t => {
    const isActive = t.mode === newMode;
    document.getElementById(t.section).classList.toggle('hidden', !isActive);
    if (t.id) {
      const tab = document.getElementById(t.id);
      tab.className = isActive ? TAB_ACTIVE : TAB_IDLE;
      tab.setAttribute('aria-pressed', String(isActive));
    }
  });
  document.querySelector('[data-trainer-tab]')?.classList.toggle('is-mode-active', newMode === 'quiz');

  if (newMode === 'flashcards') renderFlashcards();
  else if (newMode === 'mistakes') renderMistakesList();
}

function startMistakesQuiz() {
  if (state.stats.mistakesSet.size === 0) return;
  setMistakeMode(true);
  switchMode('quiz');
  initQuiz();
  window.scrollTo({ top: 0 });
}

function clearMistakes() {
  state.stats.mistakesSet.clear();
  updateStatsUI();
  resetMistakes();
}

function trainCurrentItem() {
  const itemId = document.getElementById('itemSheet').dataset.itemId;
  closeItemSheet();
  if (startQuizForItem(itemId)) switchMode('quiz');
}

function selectCategoryChip(chip) {
  document.getElementById('flashcardCategoryFilter').value = chip.dataset.categoryFilter;
  document.querySelectorAll('[data-category-filter]').forEach(other => {
    other.classList.toggle('is-selected', other === chip);
    other.setAttribute('aria-pressed', String(other === chip));
  });
  if (currentMode !== 'flashcards') switchMode('flashcards', false);
  else renderFlashcards();
}

/* ------------------------------------------------------------- events */

/* Guest → login.html, then back to the same section (and straight into the quiz if it was open). */
const goToLogin = () => location.assign(loginHref({ hash: currentMode === 'quiz' ? QUIZ_HASH : '' }));

/* Sound on / off: the header button (wider screens) and the row in the account sheet; remembered in this browser. */
const SOUND_KEY = 'residence-sound-muted';

function renderSoundState() {
  document.querySelectorAll('[data-sound-icon]').forEach(icon => { icon.textContent = sound.muted ? '🔇' : '♪'; });
  document.querySelectorAll('[data-sound-label]').forEach(label => { label.textContent = sound.muted ? 'Звук вимкнено' : 'Звук увімкнено'; });
}

function toggleSound() {
  sound.muted = !sound.muted;
  try { localStorage.setItem(SOUND_KEY, sound.muted ? '1' : '0'); } catch { /* private mode: not remembered */ }
  renderSoundState();
}

const ACTIONS = {
  goToLogin,
  toggleSound,
  skipQuizItem: nextQuizItem,
  prevQuizItem,
  checkQuizAnswer,
  nextQuizItem,
  restartQuiz,
  startMistakesQuiz,
  clearMistakes,
  closeItemSheet,
  trainCurrentItem,
  openTrainerPicker,
  closeTrainerPicker,
  openAccount,
  closeAccount,
  signOut
};

function bindEvents() {
  bindItemSheet();
  bindTrainerPicker({ onCurrentPage: () => { resumeOrRestartQuiz(); switchMode('quiz'); } });
  bindAccount();

  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const categoryChip = target.closest('[data-category-filter]');
    if (categoryChip) return selectCategoryChip(categoryChip);
    const itemCard = target.closest('[data-item-open]');
    if (itemCard) return openItemSheet(itemCard.dataset.itemOpen, itemCard);
    const modeButton = target.closest('[data-mode]');
    if (modeButton) switchMode(modeButton.dataset.mode);
    const actionButton = target.closest('[data-action]');
    if (actionButton) ACTIONS[actionButton.dataset.action]?.();
  });

  // The search field lives in the header on every mode, but it filters the catalog — show the catalog while typing.
  document.addEventListener('input', event => {
    if (event.target.dataset.inputAction !== 'renderFlashcards') return;
    if (currentMode !== 'flashcards') switchMode('flashcards', false);
    else renderFlashcards();
  });
}

/* -------------------------------------------------------------- start */

async function initializeApp() {
  // The menu does not depend on who is signed in, so it is requested right away, in parallel with the profile.
  const itemsRequest = loadItems(PAGE_ID);
  itemsRequest.catch(() => {}); // handled below; avoids an "unhandled rejection" if we leave early

  // Signed in → answers are reported to the admin; guest (null) → the trainer works, nothing leaves the browser.
  store.profile = await getViewer();
  if (store.profile === undefined) return; // blocked account, redirected to login.html

  renderLayout();
  bindEvents();
  bindHeaderScroll();
  try { sound.muted = localStorage.getItem(SOUND_KEY) === '1'; } catch { /* storage unavailable */ }
  renderSoundState();
  try {
    const statsRequest = fetchStats(); // signed in: in parallel with the menu
    store.items = await itemsRequest;
    if (!store.items.length) throw new Error('у цьому розділі ще немає позицій');
    applyStats(await statsRequest);
    renderCategoryFilters();
    initQuiz();
    updateStatsUI();
    // Opened from the trainer picker of another section (e.g. bar.html#quiz): start in the quiz.
    if (location.hash === QUIZ_HASH) {
      history.replaceState(null, '', location.pathname + location.search);
      switchMode('quiz', false);
    } else {
      switchMode('flashcards', false);
    }
    // Kitchen: the wine list is only needed for the pairing hint in an opened dish card, so it is loaded
    // after the catalog is on screen (it no longer delays the page). The card simply omits the hint until then.
    if (PAGE_ID === 'menu') loadItems('wine').then(wines => { store.wineItems = wines; }, () => {});
  } catch (error) {
    console.error('Unable to load the page data:', error);
    const status = document.getElementById('appStatus');
    status.textContent = `Не вдалося завантажити дані: ${error.message}. Перевірте інтернет і оновіть сторінку.`;
    status.classList.remove('hidden');
  }
}

// Module scripts run after the document is parsed, so the DOM is ready here.
initializeApp();
