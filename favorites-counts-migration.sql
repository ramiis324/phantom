-- Per-game favorite totals, for the star counter on a game's hover card.
--
-- profile_data.bookmarks holds one jsonb array of cleaned game names per
-- account. The hover counter needs the total across every account, which
-- the browser cannot compute from the rows it is allowed to read (and
-- should not: those arrays say who favorited what). This function is the
-- one place that aggregate happens; it returns game names and counts
-- only.
--
-- Run once in the Supabase SQL editor
-- (Dashboard -> SQL -> New query -> paste -> Run). Safe to re-run.

create or replace function public.game_favorite_counts()
returns table (clean text, favorites bigint)
language sql
security definer
set search_path = public
stable
as $$
  select b.value #>> '{}' as clean,
         count(distinct pd.user_id)::bigint as favorites
    from public.profile_data pd
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(pd.bookmarks) = 'array' then pd.bookmarks else '[]'::jsonb end
    ) as b(value)
   where jsonb_typeof(b.value) = 'string'
     and b.value #>> '{}' <> ''
   group by 1;
$$;

grant execute on function public.game_favorite_counts() to anon, authenticated;
