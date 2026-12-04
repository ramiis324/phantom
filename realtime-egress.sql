-- ---------------------------------------------------------------------
-- Realtime egress: stop streaming presence heartbeats.
--
-- Each open browser rewrites its own `profiles` row (`last_seen`, and
-- `status` when it changes) every 45 seconds so presence dots stay live.
-- With `profiles` in the realtime publication, every one of those writes
-- is pushed to every subscribed tab: N writers per beat times N readers,
-- so traffic grows with the square of the audience and one busy evening
-- can spend gigabytes without anyone sending a message.
--
-- Profile rows do not need to stream. Usernames and avatars change by
-- hand, and every view re-reads profiles when it is drawn (leaderboard,
-- messenger, account card). Messages, conversations, membership and
-- friendships stay live, so chat and incoming calls are unaffected.
--
-- Safe to re-run. Run in the Supabase SQL editor.
-- ---------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profiles'
  ) then
    alter publication supabase_realtime drop table public.profiles;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Verify: should list messages, conversations, conversation_members,
-- friendships and NOT profiles.
-- ---------------------------------------------------------------------
select tablename
from pg_publication_tables
where pubname = 'supabase_realtime' and schemaname = 'public'
order by tablename;
