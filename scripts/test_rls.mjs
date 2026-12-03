// Row Level Security test: every access rule, checked as a guest, a worker, a blocked worker and an admin,
// through the same API the browser uses (publishable key + sign-in). Run before every release:
//   npm run test:rls        (local Supabase running, .env.local filled in)
// Creates temporary accounts / items / files (prefix "zzrls") and removes them at the end, even on failure.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...Object.fromEntries((fs.existsSync(path.join(ROOT, '.env.local')) ? fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8') : '')
  .split(/\r?\n/).filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])), ...process.env };
const URL_ = env.SUPABASE_URL;
const ANON = env.SUPABASE_ANON_KEY || (await import(`file://${path.join(ROOT, 'assets/js/core/config.js').replace(/\\/g, '/')}`).catch(() => null))?.APP_CONFIG?.supabaseKey;
if (!URL_ || !env.SUPABASE_SERVICE_ROLE_KEY || !ANON) { console.error('Потрібні SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY і SUPABASE_ANON_KEY (.env.local)'); process.exit(1); }
const svc = createClient(URL_, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const client = () => createClient(URL_, ANON, { auth: { persistSession: false } });

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail });
const denied = r => Boolean(r.error) || (Array.isArray(r.data) && r.data.length === 0) || r.data === null;
const PASS = 'Rls-Test-Pass-1';
const ids = {};

async function account(username, role, active = true) {
  const { data, error } = await svc.auth.admin.createUser({ email: `${username}@staff.residence.local`, password: PASS, email_confirm: true });
  if (error) throw error;
  await svc.from('profiles').insert({ id: data.user.id, username, full_name: `RLS ${username}`, role, is_active: active });
  const c = client();
  const { error: e } = await c.auth.signInWithPassword({ email: `${username}@staff.residence.local`, password: PASS });
  if (e) throw e;
  return { id: data.user.id, c };
}

try {
  const anon = client();
  const staff = await account('zzrls.staff', 'staff');
  const other = await account('zzrls.other', 'staff');
  const blocked = await account('zzrls.blocked', 'staff');            // signed in while active, then blocked
  const admin = await account('zzrls.admin', 'admin');
  await svc.from('profiles').update({ is_active: false }).eq('id', blocked.id);
  Object.assign(ids, { staff: staff.id, other: other.id, blocked: blocked.id, admin: admin.id });

  const base = { group: 'Тест', type: 'Ром', style: 'Тест', price: '1 ₴', notes: '' };
  await svc.from('menu_items').insert([
    { page: 'bar', id: 'zzrls-active', data: { ...base, name: 'ZZRLS ACTIVE' }, sort_order: 9999, is_active: true },
    { page: 'bar', id: 'zzrls-hidden', data: { ...base, name: 'ZZRLS HIDDEN' }, sort_order: 9999, is_active: false }
  ]);
  await svc.from('quiz_attempts').insert({ user_id: other.id, page: 'bar', item_id: 'zzrls-active', item_name: 'x', is_correct: true, details: [] });

  /* ------------------------------------------------------------------ profiles */
  check('profiles: guest reads nothing', denied(await anon.from('profiles').select('id')));
  let r = await staff.c.from('profiles').select('id');
  check('profiles: worker reads only own profile', !r.error && r.data.length === 1 && r.data[0].id === staff.id, JSON.stringify(r.error || r.data?.length));
  r = await admin.c.from('profiles').select('id').in('id', [staff.id, other.id, blocked.id]);
  check('profiles: admin reads everyone', !r.error && r.data.length === 3, JSON.stringify(r.error || r.data?.length));
  r = await staff.c.from('profiles').update({ full_name: 'RLS renamed' }).eq('id', staff.id).select();
  check('profiles: worker renames self', !r.error && r.data?.[0]?.full_name === 'RLS renamed', JSON.stringify(r.error));
  r = await staff.c.from('profiles').update({ role: 'admin' }).eq('id', staff.id).select();
  const role = (await svc.from('profiles').select('role').eq('id', staff.id).single()).data.role;
  check('profiles: worker cannot make himself admin', Boolean(r.error) && role === 'staff', JSON.stringify(r));
  r = await staff.c.from('profiles').update({ is_active: false }).eq('id', staff.id).select();
  check('profiles: worker cannot change is_active', Boolean(r.error));
  r = await staff.c.from('profiles').update({ full_name: 'hijacked' }).eq('id', other.id).select();
  check('profiles: worker cannot rename someone else', denied(r) && (await svc.from('profiles').select('full_name').eq('id', other.id).single()).data.full_name === 'RLS zzrls.other');
  r = await blocked.c.from('profiles').update({ full_name: 'blocked rename' }).eq('id', blocked.id).select();
  check('profiles: blocked worker cannot rename self', denied(r));
  check('profiles: worker cannot insert / delete', denied(await staff.c.from('profiles').insert({ id: crypto.randomUUID(), username: 'zzrlsx', full_name: 'x' }).select())
    && denied(await staff.c.from('profiles').delete().eq('id', other.id).select()));

  /* ---------------------------------------------------------------- menu_items */
  const names = rr => (rr.data || []).map(x => x.id);
  r = await anon.from('menu_items').select('id').in('id', ['zzrls-active', 'zzrls-hidden']);
  check('menu: guest sees active items only', !r.error && names(r).join() === 'zzrls-active', JSON.stringify(r.error || names(r)));
  check('menu: guest cannot read service columns', Boolean((await anon.from('menu_items').select('updated_by').limit(1)).error));
  r = await staff.c.from('menu_items').select('id').in('id', ['zzrls-active', 'zzrls-hidden']);
  check('menu: worker sees active items only', !r.error && names(r).join() === 'zzrls-active', JSON.stringify(r.error || names(r)));
  r = await blocked.c.from('menu_items').select('id').in('id', ['zzrls-active', 'zzrls-hidden']);
  check('menu: blocked worker sees nothing', denied(r), JSON.stringify(names(r)));
  r = await admin.c.from('menu_items').select('id').in('id', ['zzrls-active', 'zzrls-hidden']).order('id');
  check('menu: admin sees hidden items too', !r.error && names(r).join() === 'zzrls-active,zzrls-hidden', JSON.stringify(r.error || names(r)));
  check('menu: guest / worker cannot insert', denied(await anon.from('menu_items').insert({ page: 'bar', id: 'zzrls-x', data: base }).select())
    && denied(await staff.c.from('menu_items').insert({ page: 'bar', id: 'zzrls-x', data: base }).select()));
  check('menu: worker cannot update', denied(await staff.c.from('menu_items').update({ data: { ...base, name: 'hacked' } }).eq('id', 'zzrls-active').select()));
  check('menu: worker cannot delete', denied(await staff.c.from('menu_items').delete().eq('id', 'zzrls-active').select())
    && (await svc.from('menu_items').select('id').eq('id', 'zzrls-active')).data.length === 1);
  r = await admin.c.from('menu_items').insert({ page: 'bar', id: 'zzrls-admin', data: { ...base, name: 'ZZRLS ADMIN' }, sort_order: 9999 }).select();
  check('menu: admin inserts', !r.error && r.data?.length === 1, JSON.stringify(r.error));
  r = await admin.c.from('menu_items').update({ data: { ...base, name: 'ZZRLS ADMIN 2' } }).eq('page', 'bar').eq('id', 'zzrls-admin').select();
  check('menu: admin updates', !r.error && r.data?.[0]?.data?.name === 'ZZRLS ADMIN 2', JSON.stringify(r.error));
  r = await admin.c.from('menu_items').delete().eq('page', 'bar').eq('id', 'zzrls-admin').select();
  check('menu: admin deletes', !r.error && r.data?.length === 1, JSON.stringify(r.error));

  /* ------------------------------------------------------------- quiz_attempts */
  const attempt = { page: 'bar', item_id: 'zzrls-active', item_name: 'x', is_correct: true, details: [] };
  check('attempts: guest cannot write', Boolean((await anon.from('quiz_attempts').insert(attempt)).error));
  check('attempts: worker writes own', !(await staff.c.from('quiz_attempts').insert(attempt)).error);
  check('attempts: worker cannot write for someone else', Boolean((await staff.c.from('quiz_attempts').insert({ ...attempt, user_id: other.id })).error));
  check('attempts: blocked worker cannot write', Boolean((await blocked.c.from('quiz_attempts').insert(attempt)).error));
  r = await staff.c.from('quiz_attempts').select('user_id').in('user_id', [staff.id, other.id]);
  check('attempts: worker reads only own', !r.error && r.data.length >= 1 && r.data.every(x => x.user_id === staff.id), JSON.stringify(r.error || r.data));
  r = await admin.c.from('quiz_attempts').select('user_id').in('user_id', [staff.id, other.id]);
  check('attempts: admin reads everyone', !r.error && new Set(r.data.map(x => x.user_id)).size === 2, JSON.stringify(r.error || r.data));
  check('attempts: guest reads nothing', denied(await anon.from('quiz_attempts').select('id').limit(1)));
  r = await staff.c.from('latest_item_results').select('user_id').in('user_id', [staff.id, other.id]);
  check('latest results view: worker sees only own', !r.error && r.data.every(x => x.user_id === staff.id), JSON.stringify(r.error || r.data));

  /* ----------------------------------------------------------- attempt_summary */
  check('summary: guest cannot call it', Boolean((await anon.rpc('attempt_summary')).error));
  r = await staff.c.rpc('attempt_summary');
  check('summary: worker gets only own rows', !r.error && r.data.length >= 1 && r.data.every(x => x.user_id === staff.id), JSON.stringify(r.error || r.data?.length));
  r = await admin.c.rpc('attempt_summary');
  check('summary: admin gets everyone', !r.error && [staff.id, other.id].every(id => r.data.some(x => x.user_id === id)), JSON.stringify(r.error));

  /* ------------------------------------------------------------ mistake_resets */
  const reset = { page: 'bar', cleared_at: new Date().toISOString() };
  check('mistake resets: worker saves own', !(await staff.c.from('mistake_resets').upsert(reset, { onConflict: 'user_id,page' })).error);
  check('mistake resets: worker cannot save for someone else', Boolean((await staff.c.from('mistake_resets').insert({ ...reset, user_id: other.id })).error));
  check('mistake resets: blocked worker cannot save', Boolean((await blocked.c.from('mistake_resets').insert(reset)).error));
  check('mistake resets: guest cannot save', Boolean((await anon.from('mistake_resets').insert(reset)).error));

  /* ---------------------------------------------------------- choiceqr_ignored */
  const ign = { key: 'ZZRLS|TEST', name: 'zzrls' };
  check('choiceqr ignored: guest / worker cannot add', Boolean((await anon.from('choiceqr_ignored').insert(ign)).error) && Boolean((await staff.c.from('choiceqr_ignored').insert(ign)).error));
  check('choiceqr ignored: admin adds', !(await admin.c.from('choiceqr_ignored').insert(ign)).error);
  check('choiceqr ignored: worker cannot read', denied(await staff.c.from('choiceqr_ignored').select('key').eq('key', ign.key)));
  r = await admin.c.from('choiceqr_ignored').select('key').eq('key', ign.key);
  check('choiceqr ignored: admin reads', !r.error && r.data.length === 1);
  check('choiceqr ignored: worker cannot remove', denied(await staff.c.from('choiceqr_ignored').delete().eq('key', ign.key).select()));
  r = await admin.c.from('choiceqr_ignored').delete().eq('key', ign.key).select();
  check('choiceqr ignored: admin removes', !r.error && r.data.length === 1);

  /* ------------------------------------------------------------------- storage */
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  check('storage: worker cannot upload', Boolean((await staff.c.storage.from('menu-images').upload('bar/zzrls-staff.png', png, { contentType: 'image/png' })).error));
  check('storage: guest cannot upload', Boolean((await anon.storage.from('menu-images').upload('bar/zzrls-anon.png', png, { contentType: 'image/png' })).error));
  check('storage: admin uploads', !(await admin.c.storage.from('menu-images').upload('bar/zzrls-admin.png', png, { contentType: 'image/png', upsert: true })).error);
  r = await staff.c.storage.from('menu-images').remove(['bar/zzrls-admin.png']);
  const stillThere = (await svc.storage.from('menu-images').list('bar', { search: 'zzrls-admin' })).data.length === 1;
  check('storage: worker cannot delete', stillThere, JSON.stringify(r.error));
  r = await admin.c.storage.from('menu-images').remove(['bar/zzrls-admin.png']);
  check('storage: admin deletes', !r.error && r.data?.length === 1, JSON.stringify(r.error));
} catch (error) {
  check('test run finished without an exception', false, error.message);
} finally {
  await svc.from('menu_items').delete().like('id', 'zzrls-%');
  await svc.from('choiceqr_ignored').delete().like('key', 'ZZRLS|%');
  await svc.storage.from('menu-images').remove(['bar/zzrls-admin.png', 'bar/zzrls-staff.png', 'bar/zzrls-anon.png']);
  const { data: temp } = await svc.from('profiles').select('id').like('username', 'zzrls%');
  for (const p of temp || []) await svc.auth.admin.deleteUser(p.id); // cascades to attempts / resets
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok || !r.detail ? '' : `  — ${r.detail}`}`);
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
