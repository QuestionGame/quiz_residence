-- Test attempts ("спроби") without a separate table: every answer in quiz_attempts carries its run of the quiz
-- (session_id, generated in the browser when a test starts) plus the run's mode and size; an attempt's result
-- is a GROUP BY session_id. One table, no extra insert per test, nothing to keep in sync.
-- Replaces quiz_sessions from 20261125120000 (its rows are copied into the answers first).

alter table public.quiz_attempts
  add column session_mode text check (session_mode in ('test', 'mistakes')),
  add column session_total integer check (session_total > 0);

update public.quiz_attempts a
   set session_mode = s.mode, session_total = s.total_items
  from public.quiz_sessions s
 where a.session_id = s.id;

-- An answer is either part of an attempt (all three fields) or an old answer from before attempts (none).
update public.quiz_attempts set session_id = null where session_id is not null and session_mode is null;
alter table public.quiz_attempts add constraint quiz_attempts_session_fields check (
  (session_id is null) = (session_mode is null) and (session_id is null) = (session_total is null)
);

-- The insert policy referred to quiz_sessions; answers are grouped per user, so a session id needs no check.
drop policy "attempts: active users add their own" on public.quiz_attempts;
create policy "attempts: active users add their own" on public.quiz_attempts
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_active_user());

drop function public.session_summary(uuid, text, integer);
drop table public.quiz_sessions cascade; -- also drops the session_id foreign key

-- One worker's attempts, newest first (RLS applies: staff see only their own answers).
create function public.session_summary(for_user uuid, only_page text default null, max_rows integer default 50)
returns table (
  id uuid, page text, mode text, total_items integer, started_at timestamptz, last_answer_at timestamptz,
  answered bigint, correct bigint, items bigint
)
language sql stable security invoker set search_path = '' as $$
  select a.session_id, min(a.page), min(a.session_mode), max(a.session_total), min(a.created_at), max(a.created_at),
         count(*), count(*) filter (where a.is_correct), count(distinct a.item_id)
  from public.quiz_attempts a
  where a.user_id = for_user and a.session_id is not null and (only_page is null or a.page = only_page)
  group by a.session_id
  order by min(a.created_at) desc
  limit least(greatest(max_rows, 1), 500);
$$;

revoke execute on function public.session_summary(uuid, text, integer) from anon, public;
grant execute on function public.session_summary(uuid, text, integer) to authenticated;

-- Attempts of a worker are grouped from their answers: (user_id, session_id) serves both the summary and
-- opening one attempt; it replaces the session_id-only index.
drop index if exists public.quiz_attempts_session;
create index quiz_attempts_user_session on public.quiz_attempts (user_id, session_id, created_at)
  where session_id is not null;
