/* Items tab: browse, edit, add and delete menu items of a section (table menu_items, admin-only RLS). */
import { apiFetch, supabase } from '../core/auth.js';
import { PAGE_LINKS } from '../core/pages.js';
import { escapeHtml, formatDate, openDialog, showFormErrors, slug, toast, withBusy } from './ui.js';
import { renderItemFields, readItemForm } from './item-forms.js';
import { thumbOf } from '../core/images.js';

const BUCKET = 'menu-images';
const PHOTO_MAX_SIDE = 800; // same size as the photos already in the project
const THUMB_WIDTH = 480;     // catalog-size copy, same as scripts/make_thumbs.mjs
const state = { page: 'menu', search: '', rows: [] };
const META = {
  wine: d => [d.category, d.priceHint],
  bar: d => [d.group, [d.volume, d.price].filter(Boolean).join(' · ')],
  cocktails: d => [d.group, d.price],
  menu: d => [d.group, [d.weight, d.price].filter(Boolean).join(' · ')]
};

async function loadRows() {
  const { data, error } = await supabase.from('menu_items')
    .select('page, id, data, choiceqr_name, sort_order, updated_at')
    .eq('page', state.page)
    .order('sort_order').order('name');
  if (error) throw new Error(error.message);
  state.rows = data;
}

/* Distinct existing values of a field in this section — suggestions for datalist fields. */
const suggestions = key => [...new Set(state.rows.map(row => row.data[key]).filter(v => typeof v === 'string' && v))];

function renderList(container) {
  const term = state.search.trim().toLowerCase();
  const rows = state.rows.filter(row =>
    !term || JSON.stringify(row.data).toLowerCase().includes(term));
  container.innerHTML = `
    <p class="admin-muted">${rows.length} з ${state.rows.length}</p>
    ${rows.length ? `<ul class="admin-items">${rows.map(row => {
      const [line1, line2] = META[row.page](row.data);
      return `
      <li class="admin-item">
        <button type="button" class="admin-item-open" data-edit-item="${escapeHtml(row.id)}">
          ${row.data.image ? `<img src="${escapeHtml(thumbOf(row.data) || row.data.image)}" alt="" loading="lazy" decoding="async">` : '<span class="admin-item-noimg" aria-hidden="true">—</span>'}
          <span class="admin-item-copy">
            <strong>${escapeHtml(row.data.name)}</strong>
            <small>${escapeHtml([line1, line2].filter(Boolean).join(' · '))}</small>
            <small class="admin-item-flags">${row.choiceqr_name ? '<span class="admin-badge">ChoiceQR</span>' : ''}<span>змінено ${escapeHtml(formatDate(row.updated_at))}</span></small>
          </span>
        </button>
      </li>`;
    }).join('')}</ul>` : '<p class="admin-empty">Нічого не знайдено.</p>'}`;
}

/* Resize in the browser to ≤ 800px and re-encode as WebP before upload. */
/* Photo → WebP blob: `maxSide` limits the longer side (full photo), `maxWidth` the width (catalog thumbnail). */
async function shrinkPhoto(bitmap, { maxSide = Infinity, maxWidth = Infinity }) {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height), maxWidth / bitmap.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Не вдалося обробити фото'))), 'image/webp', 0.8));
}

/* Uploads the photo (≤800 px) and its catalog thumbnail (480 px wide); returns both public URLs. */
async function uploadPhoto(page, id, file) {
  const bitmap = await createImageBitmap(file);
  const [full, small] = await Promise.all([shrinkPhoto(bitmap, { maxSide: PHOTO_MAX_SIDE }), shrinkPhoto(bitmap, { maxWidth: THUMB_WIDTH })]);
  const base = `${page}/${id}-${Date.now()}`;
  const upload = async (path, blob) => {
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/webp' });
    if (error) throw new Error(`Фото не завантажено: ${error.message}`);
    return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  };
  const [image, thumb] = await Promise.all([upload(`${base}.webp`, full), upload(`${base}.thumb.webp`, small)]);
  return { image, thumb };
}

function uniqueId(name) {
  const base = slug(name);
  const taken = new Set(state.rows.map(row => row.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/* `draft` pre-fills a NEW item (e.g. «Створити позицію» in the ChoiceQR tab): { data, choiceqr_name }. */
function itemForm(row, draft = null) {
  const data = row?.data || draft?.data || {};
  return `
    <form class="admin-form admin-item-form" novalidate>
      <div class="admin-photo">
        <div class="admin-photo-preview">${data.image ? `<img src="${escapeHtml(data.image)}" alt="">` : '<span>Без фото</span>'}</div>
        <div class="admin-photo-actions">
          <label class="admin-button is-ghost"><input type="file" name="photo" accept="image/*" hidden>Завантажити фото</label>
          ${data.image ? '<label class="admin-check"><input type="checkbox" name="removePhoto"><span>Прибрати фото</span></label>' : ''}
          <small>${!row && draft?.data?.image ? 'Фото з ChoiceQR — збережеться разом із позицією. Можна замінити своїм.' : 'Фото зменшиться до 800 px автоматично.'}</small>
        </div>
      </div>
      <div class="admin-form-grid">${renderItemFields(state.page, data, suggestions)}</div>
      <details class="admin-details">
        <summary>Прив’язка до ChoiceQR</summary>
        <label class="admin-field"><span>Назва в ChoiceQR</span>
          <input name="choiceqrName" value="${escapeHtml(row?.choiceqr_name || draft?.choiceqr_name || '')}" autocomplete="off" spellcheck="false">
          <small>Для вкладки ChoiceQR: «НАЗВА» або «КАТЕГОРІЯ|НАЗВА» як у ChoiceQR. Порожнє — позиція не синхронізується.</small></label>
        ${row ? `<p class="admin-muted">ID: <code>${escapeHtml(row.id)}</code></p>` : ''}
      </details>
      <p class="admin-form-error" role="alert" hidden></p>
      <div class="admin-form-actions">
        ${row ? '<button type="button" class="admin-button is-danger admin-delete" data-delete-item>Видалити позицію</button>' : ''}
        <button type="button" class="admin-button is-ghost" data-close>Скасувати</button>
        <button type="submit" class="admin-button">${row ? 'Зберегти' : 'Додати позицію'}</button>
      </div>
    </form>`;
}

/* Photo uploaded to our Storage bucket → its path inside the bucket ("menu/x-123.webp"); other photos → null
   (the photos that ship with the site in assets/img are not deleted). */
function storagePath(url) {
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const at = String(url || '').indexOf(marker);
  return at === -1 ? null : decodeURIComponent(String(url).slice(at + marker.length).split('?')[0]);
}

/* Deletes the item and its photo in Storage. Workers' answers about it stay in the results (stored by name). */
export async function removeItem(row) {
  const { error } = await supabase.from('menu_items').delete().eq('page', row.page).eq('id', row.id).select('id').single();
  if (error) throw new Error(`Не вдалося видалити: ${error.message}`);
  const photos = [row.data.image, row.data.thumb].map(storagePath).filter(Boolean);
  if (photos.length) await supabase.storage.from(BUCKET).remove(photos); // a leftover photo is harmless, so errors are ignored
}

/* Returns { name, photoWarning }: the item is saved even if its ChoiceQR photo could not be copied. */
async function save(form, row, draft) {
  // A ChoiceQR draft's photo (data.image = ChoiceQR URL) is kept as the starting point of a new item.
  const { data, errors } = readItemForm(state.page, form, row?.data || draft?.data || {});
  if (errors.length) throw Object.assign(new Error(errors.map(e => e.message).join('. ')), { fields: errors });
  const id = row?.id || uniqueId(data.name);

  const file = form.photo.files[0];
  const removePhoto = Boolean(form.removePhoto?.checked);
  if (file) Object.assign(data, await uploadPhoto(state.page, id, file));
  else if (removePhoto) { delete data.image; delete data.thumb; }

  const choiceqrName = form.choiceqrName.value.trim().toUpperCase() || null;
  const fields = { data, choiceqr_name: choiceqrName };
  const result = row
    ? await supabase.from('menu_items').update(fields).eq('page', state.page).eq('id', id)
    : await supabase.from('menu_items').insert({
      page: state.page, id, ...fields,
      sort_order: Math.max(-1, ...state.rows.map(r => r.sort_order)) + 1
    });
  if (result.error) throw new Error(result.error.message);

  // Linked to ChoiceQR and no photo of our own → take the ChoiceQR photo now, not on the next «Застосувати».
  const usesChoiceqrPhoto = !data.image || (draft?.data?.image && data.image === draft.data.image);
  let photoWarning = '';
  if (choiceqrName && !file && !removePhoto && !data.choiceqrPhoto && usesChoiceqrPhoto) {
    try {
      await apiFetch('sync-choiceqr', { method: 'POST', body: { photoFor: { page: state.page, id } } });
    } catch (error) {
      photoWarning = error.message;
    }
  }
  return { name: data.name, photoWarning };
}

/* «Створити позицію» from the ChoiceQR tab: call this, then go to #items — the form opens pre-filled
   as soon as this tab is visible (after its first render, or on the hash change if it was rendered before).
   prefill = { page, data, choiceqr_name }. */
let pendingDraft = null;
export function requestNewItem(prefill) {
  pendingDraft = prefill;
}

export async function renderItems(panel) {
  panel.innerHTML = `
    <div class="admin-toolbar">
      <div><h1>Позиції меню</h1><p class="admin-muted">Зміни одразу бачать працівники в каталозі й тренажері.</p></div>
      <button type="button" class="admin-button" data-new-item>+ Нова позиція</button>
    </div>
    <div class="admin-filters">
      <div class="admin-segmented" role="group" aria-label="Розділ">${PAGE_LINKS.map(link =>
        `<button type="button" data-page="${link.id}" aria-pressed="${link.id === state.page}" class="${link.id === state.page ? 'is-active' : ''}">${link.icon} ${escapeHtml(link.label)}</button>`).join('')}</div>
      <input type="search" class="admin-search" placeholder="Пошук у розділі…" aria-label="Пошук позицій" data-search>
    </div>
    <div id="itemsList"><p class="admin-muted">Завантаження…</p></div>
    <dialog id="itemDialog" class="admin-dialog admin-dialog-wide" aria-labelledby="itemDialogTitle">
      <div class="admin-dialog-head"><h2 id="itemDialogTitle"></h2><button type="button" class="admin-close" data-close aria-label="Закрити">✕</button></div>
      <div class="admin-dialog-body"></div>
    </dialog>`;

  const list = panel.querySelector('#itemsList');
  const dialog = panel.querySelector('#itemDialog');
  const reload = async () => { await loadRows(); renderList(list); };
  const showPage = async page => {
    state.page = page;
    panel.querySelectorAll('[data-page]').forEach(b => {
      const active = b.dataset.page === page;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    list.innerHTML = '<p class="admin-muted">Завантаження…</p>';
    await reload();
  };

  const open = (row, draft = null) => {
    const section = PAGE_LINKS.find(l => l.id === state.page);
    dialog.querySelector('h2').textContent = row ? row.data.name : `Нова позиція · ${section.label}`;
    dialog.querySelector('.admin-dialog-body').innerHTML = itemForm(row, draft);
    dialog.dataset.itemId = row?.id || '';
    const form = dialog.querySelector('form');
    form.photo.addEventListener('change', () => {
      const file = form.photo.files[0];
      if (file) form.querySelector('.admin-photo-preview').innerHTML = `<img src="${URL.createObjectURL(file)}" alt="">`;
    });
    // Symbol chips (₴, •): keep the input focused on press, then insert the symbol at the caret.
    form.addEventListener('mousedown', event => { if (event.target.closest('[data-insert]')) event.preventDefault(); });
    form.addEventListener('click', event => {
      const chip = event.target.closest('[data-insert]');
      if (!chip) return;
      const input = form.elements[chip.dataset.for];
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      input.setRangeText(chip.dataset.insert, start, end, 'end');
      input.focus();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      showFormErrors(form, []);
      try {
        const { name, photoWarning } = await withBusy(form.querySelector('[type=submit]'), 'Збереження…', () => save(form, row, draft));
        dialog.close();
        if (photoWarning) toast(`«${name}» збережено, але фото з ChoiceQR не скопіювалось: ${photoWarning}. Його підтягне «Застосувати» у вкладці ChoiceQR.`, 'error');
        else toast(`«${name}» збережено`);
        await reload();
      } catch (failure) {
        showFormErrors(form, failure.fields || [{ message: failure.message }]);
      }
    });
    openDialog(dialog);
  };

  panel.addEventListener('click', async event => {
    const pageButton = event.target.closest('[data-page]');
    if (pageButton) return showPage(pageButton.dataset.page);
    if (event.target.closest('[data-new-item]')) return open(null);
    const edit = event.target.closest('[data-edit-item]');
    if (edit) return open(state.rows.find(row => row.id === edit.dataset.editItem));
    const deleteButton = event.target.closest('[data-delete-item]');
    if (deleteButton) {
      const row = state.rows.find(r => r.id === dialog.dataset.itemId);
      if (!row) return;
      const confirmed = window.confirm(
        `Видалити «${row.data.name}»?

` +
        'Позиція зникне з каталогу й тестів, а також з бази без можливості відновлення. ' +
        'Відповіді працівників по ній залишаться в «Результатах».'
      );
      if (!confirmed) return;
      try {
        await withBusy(deleteButton, 'Видалення…', () => removeItem(row));
        dialog.close();
        toast(`«${row.data.name}» видалено`);
        await reload();
      } catch (error) {
        showFormErrors(dialog.querySelector('form'), [{ message: error.message }]);
      }
      return;
    }
    if (event.target.closest('[data-close]')) dialog.close();
  });
  panel.addEventListener('input', event => {
    if (event.target.matches('[data-search]')) { state.search = event.target.value; renderList(list); }
  });
  await reload();

  const openDraft = async () => {
    if (!pendingDraft) return;
    const { page, ...draft } = pendingDraft;
    pendingDraft = null;
    if (page !== state.page) await showPage(page);
    open(null, draft);
  };
  // admin/main.js shows the tab in its own hashchange listener, registered earlier, so the panel is visible here.
  window.addEventListener('hashchange', () => { if (location.hash === '#items') openDraft(); });
  await openDraft();
}
