create table if not exists public.recipe_ratings (
  user_id uuid not null references auth.users (id) on delete cascade,
  recipe_code text not null,
  rating text not null check (rating in ('like', 'dislike')),
  primary key (user_id, recipe_code)
);

alter table public.recipe_ratings enable row level security;

drop policy if exists "Users can read their own recipe ratings" on public.recipe_ratings;
create policy "Users can read their own recipe ratings"
  on public.recipe_ratings for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add their own recipe ratings" on public.recipe_ratings;
create policy "Users can add their own recipe ratings"
  on public.recipe_ratings for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own recipe ratings" on public.recipe_ratings;
create policy "Users can update their own recipe ratings"
  on public.recipe_ratings for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own recipe ratings" on public.recipe_ratings;
create policy "Users can delete their own recipe ratings"
  on public.recipe_ratings for delete
  to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.recipe_ratings to authenticated;

-- Nicht angemeldete Besucher (anon) haben keinen Zugriff auf die Tabelle.
revoke all on public.recipe_ratings from anon;
