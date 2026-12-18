-- =====================================================================
-- Phantom stats dashboard: schema, tracking and owner-only aggregates
-- =====================================================================
-- Run this once in the Supabase SQL editor:
--   Dashboard -> SQL -> New query -> paste this file -> Run.
-- It is safe to re-run. Tables use "if not exists" and functions use
-- "create or replace".
--
-- What it sets up:
--   site_views         one row per visitor + path + UTC day, with a view
--                      counter. Written only by track_view().
--   account_activity   one row per account + UTC day, with seconds played.
--                      Written by note_account_activity() and add_playtime().
--   stats_admins       emails allowed to read stats_overview(). The owner
--                      email is seeded below. Add more owners here later;
--                      the dashboard checks this table on the database side,
--                      so only a signed-in account with a listed email can
--                      read the stats.
--   stats_overview()   one JSON payload for the dashboard (owner only).
--
-- All three tables have row level security enabled and NO policies, so the
-- anon key can never read or write them directly. Only the security definer
-- functions below touch them.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Page views: one row per (UTC day, visitor, path)
-- ---------------------------------------------------------------------
create table if not exists public.site_views (
  day        date not null,
  visitor    text not null check (visitor ~ '^[A-Za-z0-9_-]{8,64}$'),
  path       text not null check (char_length(path) between 1 and 160),
  views      integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (day, visitor, path)
);

alter table public.site_views enable row level security;
revoke all on table public.site_views from anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Daily account activity: one row per (UTC day, account)
-- ---------------------------------------------------------------------
create table if not exists public.account_activity (
  day        date not null,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  seconds    bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (day, user_id)
);

alter table public.account_activity enable row level security;
revoke all on table public.account_activity from anon, authenticated;

-- Backfill a little history from the presence heartbeat so the active
-- accounts chart is not totally blank on day one. One row per non-bot
-- profile whose last_seen falls in the last 30 days. Existing rows (and
-- their seconds) are never touched.
insert into public.account_activity (day, user_id, seconds, updated_at)
select (p.last_seen at time zone 'utc')::date, p.id, 0, now()
  from public.profiles p
 where not p.bot
   and p.last_seen is not null
   and p.last_seen > now() - interval '30 days'
on conflict (day, user_id) do nothing;

-- ---------------------------------------------------------------------
-- 3. Who may read the dashboard
-- ---------------------------------------------------------------------
create table if not exists public.stats_admins (
  email text primary key
);

alter table public.stats_admins enable row level security;
revoke all on table public.stats_admins from anon, authenticated;

-- The owner email. To add another owner later, run:
--   insert into public.stats_admins (email) values ('someone@example.com')
--   on conflict do nothing;
insert into public.stats_admins (email)
values ('phantom63457@gmail.com')
on conflict (email) do nothing;

-- ---------------------------------------------------------------------
-- 4. track_view: called by views.js on every tracked page load
-- ---------------------------------------------------------------------
create or replace function public.track_view(p_visitor text, p_path text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_path text;
  v_day  date := (now() at time zone 'utc')::date;
begin
  if p_visitor is null or p_visitor !~ '^[A-Za-z0-9_-]{8,64}$' then
    return;
  end if;

  v_path := coalesce(p_path, '/');
  v_path := split_part(split_part(v_path, '?', 1), '#', 1);
  if v_path is null or v_path = '' or left(v_path, 1) <> '/' then
    v_path := '/';
  end if;
  v_path := left(v_path, 160);
  if v_path ~ '^/stats(\.html)?$' then
    return;
  end if;

  insert into public.site_views (day, visitor, path, views, updated_at)
  values (v_day, p_visitor, v_path, 1, now())
  on conflict (day, visitor, path) do update
    set views      = public.site_views.views + 1,
        updated_at = now();
end;
$$;

revoke all on function public.track_view(text, text) from public;
grant execute on function public.track_view(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 5. note_account_activity: called once per day by db.js for a profile
-- ---------------------------------------------------------------------
create or replace function public.note_account_activity(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_id is null then
    return;
  end if;
  if not exists (
    select 1 from public.profiles p where p.id = p_id and not p.bot
  ) then
    return;
  end if;

  insert into public.account_activity (day, user_id, seconds, updated_at)
  values ((now() at time zone 'utc')::date, p_id, 0, now())
  on conflict (day, user_id) do update
    set updated_at = now();
end;
$$;

revoke all on function public.note_account_activity(uuid) from public;
grant execute on function public.note_account_activity(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. add_playtime: same contract as supabase-schema.sql, plus it records
--    the delta on the account's row for today so the dashboard can show
--    minutes played today.
-- ---------------------------------------------------------------------
create or replace function public.add_playtime(p_id uuid, p_delta bigint)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total bigint;
  v_delta bigint := greatest(0, coalesce(p_delta, 0));
begin
  update public.profiles
     set total_playtime    = greatest(0, total_playtime + v_delta),
         playtime_delta     = 0,
         playtime_synced_at = now()
   where id = p_id
  returning total_playtime into v_total;

  -- no row matched: the profile is not in the database (yet)
  if v_total is null then
    return null;
  end if;

  if v_delta > 0 then
    insert into public.account_activity (day, user_id, seconds, updated_at)
    values ((now() at time zone 'utc')::date, p_id, v_delta, now())
    on conflict (day, user_id) do update
      set seconds    = public.account_activity.seconds + excluded.seconds,
          updated_at = now();
  end if;

  return v_total;
end;
$$;

revoke all on function public.add_playtime(uuid, bigint) from public;
grant execute on function public.add_playtime(uuid, bigint) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 7. stats_is_admin: is the current JWT's email on the owner list?
-- ---------------------------------------------------------------------
create or replace function public.stats_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.stats_admins a
     where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

revoke all on function public.stats_is_admin() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 8. stats_overview: one JSON payload for the dashboard (owner only)
-- ---------------------------------------------------------------------
create or replace function public.stats_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_today     date := (now() at time zone 'utc')::date;
  v_yesterday date := v_today - 1;
  v_result    jsonb;
begin
  if not public.stats_is_admin() then
    raise exception 'not allowed' using errcode = 'P0001';
  end if;

  with
  day_series as (
    select (generate_series(v_today - 29, v_today, interval '1 day'))::date as day
  ),
  view_days as (
    select day,
           coalesce(sum(views), 0)::int as views,
           count(distinct visitor)::int as visitors
      from public.site_views
     where day between v_today - 29 and v_today
     group by day
  ),
  activity_days as (
    select day,
           count(*)::int as active,
           coalesce(sum(seconds), 0)::bigint as play_seconds
      from public.account_activity
     where day between v_today - 29 and v_today
     group by day
  ),
  signup_days as (
    select (created_at at time zone 'utc')::date as day,
           count(*)::int as new_accounts
      from public.profiles
     where not bot
       and (created_at at time zone 'utc')::date between v_today - 29 and v_today
     group by 1
  ),
  daily as (
    select jsonb_agg(
             jsonb_build_object(
               'day', to_char(d.day, 'YYYY-MM-DD'),
               'views', coalesce(v.views, 0),
               'visitors', coalesce(v.visitors, 0),
               'active', coalesce(a.active, 0),
               'new_accounts', coalesce(s.new_accounts, 0),
               'play_seconds', coalesce(a.play_seconds, 0)
             ) order by d.day
           ) as arr
      from day_series d
      left join view_days v on v.day = d.day
      left join activity_days a on a.day = d.day
      left join signup_days s on s.day = d.day
  ),
  top_games as (
    select jsonb_agg(
             jsonb_build_object(
               'clean', t.clean,
               'seconds', t.seconds,
               'players', t.players
             ) order by t.seconds desc
           ) as arr
      from (
        select g.key as clean,
               sum(g.value::numeric)::bigint as seconds,
               count(distinct pd.user_id)::int as players
          from public.profile_data pd
          cross join lateral jsonb_each(
            case when jsonb_typeof(pd.playtime) = 'object' then pd.playtime else '{}'::jsonb end
          ) as g(key, value)
         where jsonb_typeof(g.value) = 'number'
           and g.value::numeric > 0
           and btrim(g.key) <> ''
         group by g.key
         order by seconds desc
         limit 6
      ) t
  ),
  top_pages as (
    select jsonb_agg(
             jsonb_build_object(
               'path', t.path,
               'views', t.views,
               'visitors', t.visitors
             ) order by t.views desc
           ) as arr
      from (
        select path,
               sum(views)::int as views,
               count(distinct visitor)::int as visitors
          from public.site_views
         where day > v_today - 30
         group by path
         order by sum(views) desc
         limit 5
      ) t
  ),
  recent_accounts as (
    select jsonb_agg(
             jsonb_build_object(
               'username', t.username,
               'created_at', t.created_at
             ) order by t.created_at desc
           ) as arr
      from (
        select username, created_at
          from public.profiles
         where not bot
         order by created_at desc
         limit 5
      ) t
  ),
  mirrors_recent as (
    select jsonb_agg(
             jsonb_build_object(
               'host', t.host,
               'last_seen', t.last_seen
             ) order by t.last_seen desc nulls last
           ) as arr
      from (
        select host, last_seen
          from public.site_mirrors
         order by last_seen desc nulls last
         limit 6
      ) t
  )
  select jsonb_build_object(
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'generated_at', now(),
    'views', jsonb_build_object(
      'today', coalesce((select sum(views) from public.site_views where day = v_today), 0)::int,
      'yesterday', coalesce((select sum(views) from public.site_views where day = v_yesterday), 0)::int,
      'total', coalesce((select sum(views) from public.site_views), 0)::int,
      'visitors_today', (select count(distinct visitor) from public.site_views where day = v_today)::int,
      'visitors_yesterday', (select count(distinct visitor) from public.site_views where day = v_yesterday)::int,
      'visitors_30d', (select count(distinct visitor) from public.site_views where day > v_today - 30)::int
    ),
    'accounts', jsonb_build_object(
      'total', (select count(*) from public.profiles where not bot)::int,
      'new_today', (
        select count(*) from public.profiles
         where not bot and (created_at at time zone 'utc')::date = v_today
      )::int,
      'new_yesterday', (
        select count(*) from public.profiles
         where not bot and (created_at at time zone 'utc')::date = v_yesterday
      )::int,
      'active_today', (
        select count(*) from public.account_activity where day = v_today
      )::int,
      'active_yesterday', (
        select count(*) from public.account_activity where day = v_yesterday
      )::int,
      'online_now', (
        select count(*) from public.profiles
         where not bot
           and last_seen > now() - interval '90 seconds'
           and coalesce(status, 'online') <> 'offline'
      )::int
    ),
    'play', jsonb_build_object(
      'seconds_today', coalesce((
        select sum(seconds) from public.account_activity where day = v_today
      ), 0)::bigint,
      'total_seconds', coalesce((
        select sum(total_playtime) from public.profiles where not bot
      ), 0)::bigint,
      'players_today', (
        select count(*) from public.account_activity
         where day = v_today and seconds > 0
      )::int
    ),
    'messages', jsonb_build_object(
      'today', (
        select count(*) from public.messages
         where (created_at at time zone 'utc')::date = v_today
      )::int,
      'total', (select count(*) from public.messages)::int
    ),
    'daily', coalesce((select arr from daily), '[]'::jsonb),
    'top_games', coalesce((select arr from top_games), '[]'::jsonb),
    'top_pages', coalesce((select arr from top_pages), '[]'::jsonb),
    'recent_accounts', coalesce((select arr from recent_accounts), '[]'::jsonb),
    'mirrors', jsonb_build_object(
      'total', (select count(*) from public.site_mirrors)::int,
      'recent', coalesce((select arr from mirrors_recent), '[]'::jsonb)
    )
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.stats_overview() from public;
revoke all on function public.stats_overview() from anon;
grant execute on function public.stats_overview() to authenticated;

-- =====================================================================
-- Optional checks after running (paste one at a time in the SQL editor):
--
--   -- Confirm the tables exist and RLS is on:
--   select tablename, rowsecurity from pg_tables
--    where schemaname = 'public'
--      and tablename in ('site_views', 'account_activity', 'stats_admins');
--
--   -- Confirm the owner list:
--   select email from public.stats_admins;
--
--   -- Simulate one page view and one active day (safe; uses a fake id):
--   select public.track_view('testvisitor12345', '/');
--   select day, path, views from public.site_views order by updated_at desc limit 5;
--   delete from public.site_views where visitor = 'testvisitor12345';
--
--   -- Read the dashboard payload as the signed-in owner (from the browser
--   -- console on stats.html, or from SQL by setting the role/claims):
--   select public.stats_overview();
-- =====================================================================
