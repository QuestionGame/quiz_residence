-- Test attempts ("спроби"): every run of the quiz is one row, and each answer in quiz_attempts points to it.
-- The trainer creates the row lazily with the first checked answer (an opened and abandoned test leaves nothing)
-- and stamps finished_at when the finish screen is reached. Answer counts are not stored here: they are
-- computed from quiz_attempts (session_summary), so they can never drift from the answers themselves.
-- Answers saved before this migration have session_id = null and still count in all totals.

create table public.quiz_sessions (
  id uuid primary key,                       -- generated in the browser, so answers can reference it at once
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  page text not null check (page in ('wine', 'bar', 'cocktails', 'menu')),
  mode text not null check (mode in ('test', 'mistakes')),
  total_items integer not null check (total_items > 0), -- positions in the test when it started
  started_at timestamptz not null default now(),
  finished_at timestamptz,                   -- null: the test was left before the end
  check (finished_at is null or finished_at >= started_at)
);

create index quiz_sessions_user_time on public.quiz_sessions (user_id, started_at desc);

alter table public.quiz_sessions enable row level security;

create policy "sessions: active users start their own" on public.quiz_sessions
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_active_user());

create policy "sessions: read own, admins read all" on public.quiz_sessions
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

-- The only change a worker can make: mark their own test finished (column grant below).
create policy "sessions: active users finish their own" on public.quiz_sessions
  for update to authenticated
  using (user_id = (select auth.uid()) and public.is_active_user())
  with check (user_id = (select auth.uid()));

revoke all on public.quiz_sessions from anon;
revoke update on public.quiz_sessions from authenticated;
grant update (finished_at) on public.quiz_sessions to authenticated;

/* ------------------------------------------------------ answers → attempt */

alter table public.quiz_attempts
  add column session_id uuid references public.quiz_sessions (id) on delete set null;

create index quiz_attempts_session on public.quiz_attempts (session_id) where session_id is not null;

-- An answer may only be filed under the user's own attempt.
drop policy "attempts: active users add their own" on public.quiz_attempts;
create policy "attempts: active users add their own" on public.quiz_attempts
  for insert to authenticated
  with check (
    user_id = (select auth.uid()) and public.is_active_user()
    and (session_id is null or exists (
      select 1 from public.quiz_sessions s where s.id = session_id and s.user_id = (select auth.uid())
    ))
  );

/* ------------------------------------------------------ attempt summary */

-- Attempts of one worker, newest first, with answered / correct counts (RLS applies: staff see only their own).
create function public.session_summary(for_user uuid, only_page text default null, max_rows integer default 50)
returns table (
  id uuid, page text, mode text, total_items integer, started_at timestamptz, finished_at timestamptz,
  answered bigint, correct bigint, last_answer_at timestamptz
)
language sql stable security invoker set search_path = '' as $$
  select s.id, s.page, s.mode, s.total_items, s.started_at, s.finished_at,
         count(a.id), count(a.id) filter (where a.is_correct), max(a.created_at)
  from public.quiz_sessions s
  left join public.quiz_attempts a on a.session_id = s.id
  where s.user_id = for_user and (only_page is null or s.page = only_page)
  group by s.id
  order by s.started_at desc
  limit least(greatest(max_rows, 1), 500);
$$;

revoke execute on function public.session_summary(uuid, text, integer) from anon, public;
grant execute on function public.session_summary(uuid, text, integer) to authenticated;
