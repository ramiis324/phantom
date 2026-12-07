-- Per-game favorite totals, for the star counter on a game's hover card.
--
-- profile_data.bookmarks holds one jsonb array of game names per account.
-- The hover counter needs the total across every account, which the
-- browser cannot compute from the rows it is allowed to read (and should
-- not: those arrays say who favorited what). This function is the one
-- place that aggregate happens; it returns game names and counts only.
--
-- Keys are normalised the same way the site's cleanNameOf does (strip
-- everything that is not a letter or digit, lowercase). Favorites saved
-- before that format was settled still count instead of landing under a
-- key the hover card never looks up.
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
  select t.clean,
         count(distinct t.user_id)::bigint as favorites
    from (
      select pd.user_id,
             lower(regexp_replace(b.value #>> '{}', '[^a-zA-Z0-9]', '', 'g')) as clean
        from public.profile_data pd
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(pd.bookmarks) = 'array' then pd.bookmarks else '[]'::jsonb end
        ) as b(value)
       where jsonb_typeof(b.value) = 'string'
    ) t
   where t.clean <> ''
   group by t.clean;
$$;

grant execute on function public.game_favorite_counts() to anon, authenticated;
