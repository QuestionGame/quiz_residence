-- RLS performance (same rules, same meaning — only how they are evaluated changes).
--
-- is_admin() / is_active_user() were called directly in the policies, so Postgres could evaluate them for
-- every row a query touches — each call is a lookup in profiles. Wrapped in (select …) they become an
-- InitPlan: evaluated once per query (Supabase's documented RLS performance pattern).
-- Measured locally with 50 000 attempts: the admin results summary went from ~1.3 s to the time of the
-- aggregation itself.

alter policy "profiles: read own, admins read all" on public.profiles
  using (id = (select auth.uid()) or (select public.is_admin()));
alter policy "profiles: active user renames self" on public.profiles
  using (id = (select auth.uid()) and (select public.is_active_user()))
  with check (id = (select auth.uid()));

alter policy "menu: active staff read active items, admins read all" on public.menu_items
  using ((select public.is_admin()) or (is_active and (select public.is_active_user())));
alter policy "menu: admins insert" on public.menu_items
  with check ((select public.is_admin()));
alter policy "menu: admins update" on public.menu_items
  using ((select public.is_admin())) with check ((select public.is_admin()));
alter policy "menu: admins delete" on public.menu_items
  using ((select public.is_admin()));

alter policy "attempts: active users add their own" on public.quiz_attempts
  with check (user_id = (select auth.uid()) and (select public.is_active_user()));
alter policy "attempts: read own, admins read all" on public.quiz_attempts
  using (user_id = (select auth.uid()) or (select public.is_admin()));

alter policy "mistake resets: own rows" on public.mistake_resets
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and (select public.is_active_user()));

alter policy "choiceqr ignored: admins read" on public.choiceqr_ignored
  using ((select public.is_admin()));
alter policy "choiceqr ignored: admins add" on public.choiceqr_ignored
  with check ((select public.is_admin()));
alter policy "choiceqr ignored: admins remove" on public.choiceqr_ignored
  using ((select public.is_admin()));

alter policy "menu images: admins read" on storage.objects
  using (bucket_id = 'menu-images' and (select public.is_admin()));
alter policy "menu images: admins upload" on storage.objects
  with check (bucket_id = 'menu-images' and (select public.is_admin()));
alter policy "menu images: admins update" on storage.objects
  using (bucket_id = 'menu-images' and (select public.is_admin()));
alter policy "menu images: admins delete" on storage.objects
  using (bucket_id = 'menu-images' and (select public.is_admin()));

-- latest_item_results ("latest answer per item": the mistakes bank) is DISTINCT ON (user_id, page, item_id)
-- ordered by created_at desc. This index serves it directly instead of sorting all of a worker's attempts.
create index if not exists quiz_attempts_latest_per_item
  on public.quiz_attempts (user_id, page, item_id, created_at desc);
