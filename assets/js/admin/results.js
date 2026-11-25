/* Results tab: every worker's quiz results (all time) by section, with a per-worker breakdown. */
import { supabase } from '../core/auth.js';
import { PAGE_LINKS } from '../core/pages.js';
import { accuracyTone, escapeHtml, formatAgo, formatDate, openDialog, percent } from './ui.js';

const SECTIONS = Object.fromEntries(PAGE_LINKS.map(link => [link.id, link]));
const filters = { page: 'all' };

const accuracyCell = (correct, total) => {
  const value = percent(correct, total);
  return value == null ? '<span class="admin-muted">—</span>' : `<span class="accuracy ${accuracyTone(value)}">${value}%</span>`;
};

function segmented(name, options, current) {
  return `<div class="admin-segmented" role="group" aria-label="${name}">${options.map(o =>
    `<button type="button" data-filter="${name}" data-value="${o.id}" aria-pressed="${o.id === current}" class="${o.id === current ? 'is-active' : ''}">${escapeHtml(o.label)}</button>`).join('')}</div>`;
}

async function loadSummary() {
  const [{ data: rows, error }, { data: people, error: peopleError }] = await Promise.all([
    supabase.rpc('attempt_summary', { only_page: filters.page === 'all' ? null : filters.page }),
    supabase.from('profiles').select('id, username, full_name, role, is_active').order('full_name')
  ]);
  if (error || peopleError) throw new Error((error || peopleError).message);

  const byUser = new Map(people.map(p => [p.id, { ...p, attempts: 0, correct: 0, items: 0, lastAt: null, pages: {} }]));
  for (const row of rows) {
    const user = byUser.get(row.user_id);
    if (!user) continue;
    user.attempts += row.attempts;
    user.correct += row.correct;
    user.items += row.items;
    if (!user.lastAt || row.last_at > user.lastAt) user.lastAt = row.last_at;
    user.pages[row.page] = row;
  }
  // Workers first (admins only if they trained); most recent activity on top, then by name.
  return [...byUser.values()]
    .filter(user => user.role === 'staff' || user.attempts)
    .sort((a, b) => (b.lastAt || '').localeCompare(a.lastAt || '') || a.full_name.localeCompare(b.full_name, 'uk'));
}

function renderTable(users) {
  const allSections = filters.page === 'all';
  if (!users.length) return '<p class="admin-empty">Ще немає працівників. Створіть їх у вкладці «Користувачі».</p>';
  const head = allSections
    ? PAGE_LINKS.map(link => `<th class="num">${link.icon} ${escapeHtml(link.label)}</th>`).join('')
    : '<th class="num">Позицій</th>';
  return `
    <div class="admin-table-wrap">
      <table class="admin-table admin-results-table">
        <thead><tr><th>Працівник</th><th class="num">Відповідей</th><th class="num">Точність</th>${head}<th>Остання активність</th></tr></thead>
        <tbody>${users.map(user => `
          <tr data-user="${user.id}" tabindex="0" class="is-clickable ${user.is_active ? '' : 'is-inactive'}">
            <td data-label="Працівник"><strong>${escapeHtml(user.full_name)}</strong><small>@${escapeHtml(user.username)}${user.is_active ? '' : ' · заблоковано'}</small></td>
            <td data-label="Відповідей" class="num">${user.attempts || '<span class="admin-muted">0</span>'}</td>
            <td data-label="Точність" class="num">${accuracyCell(user.correct, user.attempts)}</td>
            ${allSections
              ? PAGE_LINKS.map(link => `<td data-label="${escapeHtml(link.label)}" class="num">${accuracyCell(user.pages[link.id]?.correct, user.pages[link.id]?.attempts)}</td>`).join('')
              : `<td data-label="Позицій" class="num">${user.items}</td>`}
            <td data-label="Остання активність">${user.lastAt ? `${escapeHtml(formatAgo(user.lastAt))}<small>${escapeHtml(formatDate(user.lastAt))}</small>` : '<span class="admin-muted">не тренувався</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}


/* ------------------------------------------------------- answers in detail */

const quote = value => `«${escapeHtml(value)}»`;

/* One question of an answer: what was chosen, whether it was right and, if not, what was expected.
   details = [{ key, label, correct: [...], chosen: [...], isCorrect, optional }] (see quiz.js). */
function renderQuestion(q) {
  const correct = q.correct || [];
  const chosen = (q.chosen || []).filter(Boolean);
  const tone = q.isCorrect ? 'is-right' : q.optional ? 'is-optional' : 'is-wrong';
  const mark = q.isCorrect ? '✓' : q.optional ? '△' : '✕';
  let answer;
  if (correct.length > 1 || chosen.length > 1) {
    // Checklist (composition, allergens): every value marked right / extra / missed.
    const values = [
      ...chosen.map(v => `<span class="${correct.includes(v) ? 'is-right' : 'is-wrong'}">${escapeHtml(v)}</span>`),
      ...correct.filter(v => !chosen.includes(v)).map(v => `<span class="is-missed" title="не позначено">${escapeHtml(v)}</span>`)
    ];
    answer = values.length ? `<span class="admin-answer-values">${values.join('')}</span>` : '<span class="admin-muted">нічого не обрано</span>';
  } else if (q.isCorrect) {
    answer = `<span>${quote(chosen[0] ?? '—')}</span>`;
  } else {
    answer = `<span>обрано ${quote(chosen[0] ?? '—')}</span><span class="admin-answer-expected">правильно ${quote(correct[0] ?? '—')}</span>`;
  }
  return `<li class="${tone}"><span class="admin-answer-mark" aria-hidden="true">${mark}</span>
    <span class="admin-answer-label">${escapeHtml(q.label)}${q.optional && !q.isCorrect ? ' <small>(не впливає на результат)</small>' : ''}</span>
    <span class="admin-answer-value">${answer}</span></li>`;
}

/* A list of answers with a filter: all / with mistakes / correct. */
function renderAnswerList(attempts) {
  const wrong = attempts.filter(a => !a.is_correct).length;
  const filter = (value, label, count) =>
    `<button type="button" data-answer-filter="${value}" aria-pressed="${value === 'all'}" class="${value === 'all' ? 'is-active' : ''}">${label} <span>${count}</span></button>`;
  return `
    <div class="admin-segmented admin-answer-filter" role="group" aria-label="Які відповіді показати">
      ${filter('all', 'Усі', attempts.length)}${filter('wrong', '✕ Помилки', wrong)}${filter('right', '✓ Правильні', attempts.length - wrong)}
    </div>
    <ul class="admin-attempts">${attempts.map(a => `
      <li class="${a.is_correct ? 'is-right' : 'is-wrong'}" data-correct="${a.is_correct}">
        <span class="admin-attempt-mark" aria-label="${a.is_correct ? 'правильно' : 'помилка'}">${a.is_correct ? '✓' : '✕'}</span>
        <span><strong>${SECTIONS[a.page].icon} ${escapeHtml(a.item_name)}</strong>
          ${(a.details || []).length ? `<ul class="admin-answer-questions">${a.details.map(renderQuestion).join('')}</ul>` : ''}</span>
        <time datetime="${a.created_at}">${escapeHtml(formatDate(a.created_at))}</time>
      </li>`).join('')}</ul>`;
}

function applyAnswerFilter(button) {
  const group = button.closest('.admin-answer-filter');
  group.querySelectorAll('[data-answer-filter]').forEach(b => {
    const active = b === button;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  const value = button.dataset.answerFilter;
  group.nextElementSibling.querySelectorAll(':scope > li').forEach(li => {
    li.hidden = value !== 'all' && li.dataset.correct !== String(value === 'right');
  });
}

/* ------------------------------------------------------- test attempts (grouped by session_id) */

const SESSION_MODES = { test: 'Тест', mistakes: 'Робота над помилками' };
/* An attempt is over as soon as the worker leaves the test (the trainer starts a new one next time),
   so there is no "in progress": either every position of the test was answered, or it ended early. */
function sessionStatus(s) {
  return Number(s.items) >= s.total_items
    ? '<span class="admin-badge is-ok">Пройдено повністю</span>'
    : '<span class="admin-badge is-warn">Завершено достроково</span>';
}

function renderSessions(sessions) {
  if (!sessions.length) {
    return '<p class="admin-muted">Проходжень ще немає. Відповіді, дані раніше, — в «Останніх відповідях» нижче.</p>';
  }
  return `<div class="admin-sessions">${sessions.map(s => {
    const answered = Number(s.answered);
    const correct = Number(s.correct);
    return `
    <details class="admin-session" data-session="${s.id}">
      <summary>
        <span class="admin-session-main">
          <strong>${SECTIONS[s.page].icon} ${escapeHtml(SECTIONS[s.page].label)} · ${SESSION_MODES[s.mode] || escapeHtml(s.mode)}</strong>
          <small><time datetime="${s.started_at}">${escapeHtml(formatDate(s.started_at))}</time></small>
        </span>
        <span class="admin-session-score">
          <span>${correct} з ${answered} правильно${s.mode === 'test' ? `<small>пройдено ${s.items} з ${s.total_items} позицій</small>` : ''}</span>
          ${accuracyCell(correct, answered)}
          ${sessionStatus(s)}
        </span>
      </summary>
      <div class="admin-session-body"><p class="admin-muted">Завантаження…</p></div>
    </details>`;
  }).join('')}</div>`;
}

/* An attempt's answers are loaded when it is opened for the first time. */
async function loadSessionAnswers(details, userId) {
  if (details.dataset.loaded) return;
  details.dataset.loaded = '1';
  const body = details.querySelector('.admin-session-body');
  const { data, error } = await supabase.from('quiz_attempts')
    .select('page, item_name, is_correct, details, created_at')
    .eq('user_id', userId)
    .eq('session_id', details.dataset.session)
    .order('created_at', { ascending: true });
  if (error) {
    delete details.dataset.loaded;
    body.innerHTML = `<p class="admin-error">${escapeHtml(error.message)}</p>`;
    return;
  }
  body.innerHTML = data.length ? renderAnswerList(data) : '<p class="admin-muted">Відповідей немає.</p>';
}

async function openWorker(dialog, user) {
  dialog.querySelector('.admin-dialog-body').innerHTML = '<p class="admin-muted">Завантаження…</p>';
  dialog.querySelector('h2').textContent = user.full_name;
  if (!dialog.open) openDialog(dialog);

  const onlyPage = filters.page === 'all' ? null : filters.page;
  let query = supabase.from('quiz_attempts')
    .select('page, item_id, item_name, is_correct, details, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false }).limit(500);
  if (onlyPage) query = query.eq('page', onlyPage);
  const [{ data: attempts, error }, { data: sessions, error: sessionsError }] = await Promise.all([
    query,
    supabase.rpc('session_summary', { for_user: user.id, only_page: onlyPage, max_rows: 50 })
  ]);
  if (error || sessionsError) {
    dialog.querySelector('.admin-dialog-body').innerHTML = `<p class="admin-error">${escapeHtml((error || sessionsError).message)}</p>`;
    return;
  }

  const perItem = new Map();
  for (const a of attempts) {
    const key = `${a.page}/${a.item_id}`;
    const entry = perItem.get(key) || { page: a.page, name: a.item_name, total: 0, wrong: 0 };
    entry.total++;
    if (!a.is_correct) entry.wrong++;
    perItem.set(key, entry);
  }
  const problems = [...perItem.values()].filter(e => e.wrong).sort((a, b) => b.wrong - a.wrong || b.total - a.total).slice(0, 8);
  const correct = attempts.filter(a => a.is_correct).length;

  dialog.dataset.workerId = user.id;
  dialog.querySelector('.admin-dialog-body').innerHTML = `
    <div class="admin-dialog-tools">
      <p class="admin-muted">@${escapeHtml(user.username)}${filters.page === 'all' ? '' : ` · ${escapeHtml(SECTIONS[filters.page].label)}`}${attempts.length === 500 ? ' · показано останні 500 відповідей' : ''}</p>
      <button type="button" class="admin-button is-ghost" data-refresh-worker>↻ Оновити</button>
    </div>
    <div class="admin-stats">
      <div><span>Відповідей</span><strong>${attempts.length}</strong></div>
      <div><span>Точність</span><strong>${accuracyCell(correct, attempts.length)}</strong></div>
      <div><span>Позицій</span><strong>${perItem.size}</strong></div>
      <div><span>Проходжень</span><strong>${sessions.length}${sessions.length === 50 ? '+' : ''}</strong></div>
    </div>
    <h3>Проходження тесту</h3>
    <p class="admin-muted">Кожен запуск тренажера окремо, найновіші зверху. Натисніть, щоб побачити кожну відповідь: що обрано, де правильно, де помилка.</p>
    ${renderSessions(sessions)}
    <h3>Найчастіші помилки</h3>
    ${problems.length ? `<ul class="admin-problems">${problems.map(p => `
      <li><span>${SECTIONS[p.page].icon} ${escapeHtml(p.name)}</span><span class="admin-muted">${p.wrong} з ${p.total} невірно</span></li>`).join('')}</ul>`
      : '<p class="admin-muted">Помилок немає.</p>'}
    <h3>Останні відповіді</h3>
    ${attempts.length ? renderAnswerList(attempts.slice(0, 40)) : '<p class="admin-muted">Відповідей ще немає.</p>'}`;

  // <details> "toggle" does not bubble, so each attempt gets its own listener.
  dialog.querySelectorAll('.admin-session').forEach(details => {
    details.addEventListener('toggle', () => { if (details.open) loadSessionAnswers(details, user.id); });
  });
}

const timeFormat = new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export async function renderResults(panel) {
  panel.innerHTML = `
    <div class="admin-toolbar">
      <div><h1>Результати працівників</h1><p class="admin-muted">Відповіді в тренажері. Натисніть на працівника, щоб побачити його проходження й помилки.</p></div>
      <div class="admin-filters">
        ${segmented('page', [{ id: 'all', label: 'Усі розділи' }, ...PAGE_LINKS.map(l => ({ id: l.id, label: `${l.icon} ${l.label}` }))], filters.page)}
        <button type="button" class="admin-button is-ghost" data-refresh>↻ Оновити</button>
        <span class="admin-muted admin-updated" data-updated aria-live="polite"></span>
      </div>
    </div>
    <div id="resultsTable"><p class="admin-muted">Завантаження…</p></div>
    <dialog id="workerDialog" class="admin-dialog admin-dialog-wide" aria-labelledby="workerDialogTitle">
      <div class="admin-dialog-head"><h2 id="workerDialogTitle"></h2><button type="button" class="admin-close" data-close aria-label="Закрити">✕</button></div>
      <div class="admin-dialog-body"></div>
    </dialog>`;

  const dialog = panel.querySelector('#workerDialog');
  const table = panel.querySelector('#resultsTable');
  const refreshButton = panel.querySelector('[data-refresh]');
  let users = [];
  let loading = false;

  // Keeps the current table on screen while reloading (no flash), and shows when it was last updated.
  const refresh = async ({ quiet = false } = {}) => {
    if (loading) return;
    loading = true;
    refreshButton.disabled = true;
    refreshButton.textContent = 'Оновлення…';
    if (!quiet) table.innerHTML = '<p class="admin-muted">Завантаження…</p>';
    try {
      users = await loadSummary();
      table.innerHTML = renderTable(users);
      panel.querySelector('[data-updated]').textContent = `оновлено о ${timeFormat.format(new Date())}`;
    } catch (error) {
      table.innerHTML = `<p class="admin-error">${escapeHtml(error.message)}</p>`;
    } finally {
      loading = false;
      refreshButton.disabled = false;
      refreshButton.textContent = '↻ Оновити';
    }
  };

  panel.addEventListener('click', event => {
    const answerFilter = event.target.closest('[data-answer-filter]');
    if (answerFilter) return applyAnswerFilter(answerFilter);
    if (event.target.closest('[data-refresh]')) return refresh({ quiet: true });
    if (event.target.closest('[data-refresh-worker]')) {
      const user = users.find(u => u.id === dialog.dataset.workerId);
      if (user) openWorker(dialog, user);
      return;
    }
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      filters[filter.dataset.filter] = filter.dataset.value;
      panel.querySelectorAll(`[data-filter="${filter.dataset.filter}"]`).forEach(b => {
        const active = b === filter;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      refresh();
      return;
    }
    if (event.target.closest('[data-close]')) return dialog.close();
    const row = event.target.closest('[data-user]');
    if (row) openWorker(dialog, users.find(u => u.id === row.dataset.user));
  });
  panel.addEventListener('keydown', event => {
    const row = event.target.closest?.('[data-user]');
    if (row && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openWorker(dialog, users.find(u => u.id === row.dataset.user));
    }
  });
  await refresh();
}
