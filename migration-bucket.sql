-- spicybckt – bucket list (doplněk k schema.sql, lze spustit opakovaně)

create table if not exists public.bucket_items (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null default 'zazitek'
    check (category in ('zazitek', 'misto', 'jidlo', 'adrenalin', 'jine')),
  place_id uuid references public.places on delete set null,
  done_at timestamptz,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

alter table public.bucket_items enable row level security;
drop policy if exists "bucket couple" on public.bucket_items;
create policy "bucket couple" on public.bucket_items for all to authenticated
  using (public.is_member()) with check (public.is_member());

-- Kategorie "Místo" = špendlík "Chceme jet". Databáze je drží v souladu.
create or replace function public.spicy_place_bucket_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.kind = 'wish' then
      insert into bucket_items (title, category, place_id, created_by, created_at)
      values (new.title, 'misto', new.id, new.created_by, new.created_at);
    end if;
    return new;
  end if;

  -- UPDATE
  update bucket_items set title = new.title
    where place_id = new.id and category = 'misto' and title is distinct from new.title;
  if old.kind = 'wish' and new.kind = 'memory' then
    update bucket_items set done_at = coalesce(done_at, now())
      where place_id = new.id and category = 'misto';
  elsif old.kind = 'memory' and new.kind = 'wish' then
    update bucket_items set done_at = null
      where place_id = new.id and category = 'misto';
    if not exists (select 1 from bucket_items where place_id = new.id and category = 'misto') then
      insert into bucket_items (title, category, place_id, created_by)
      values (new.title, 'misto', new.id, new.created_by);
    end if;
  end if;
  return new;
end $$;

create or replace function public.spicy_place_bucket_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from bucket_items where place_id = old.id and category = 'misto';
  return old;
end $$;

drop trigger if exists spicy_place_bucket_sync on public.places;
create trigger spicy_place_bucket_sync
  after insert or update on public.places for each row execute function public.spicy_place_bucket_sync();

drop trigger if exists spicy_place_bucket_delete on public.places;
create trigger spicy_place_bucket_delete
  before delete on public.places for each row execute function public.spicy_place_bucket_delete();

-- Stávající "chceme jet" špendlíky se objeví v bucket listu
insert into public.bucket_items (title, category, place_id, created_by, created_at)
select p.title, 'misto', p.id, p.created_by, p.created_at
from public.places p
where p.kind = 'wish'
  and not exists (select 1 from public.bucket_items b where b.place_id = p.id and b.category = 'misto');

-- Živá synchronizace
do $$
begin
  execute 'alter publication supabase_realtime add table public.bucket_items';
exception when duplicate_object then null;
end $$;
