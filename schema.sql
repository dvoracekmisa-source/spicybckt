-- spicybckt – databáze
-- Celý tento soubor vlož do Supabase → SQL Editor → New query a klikni na Run.

-- Profily (jméno, které se ukazuje u hodnocení a komentářů)
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text not null default '',
  created_at timestamptz not null default now()
);

-- Místa (špendlíky): vzpomínka = byli jsme tu, wish = chceme jet
create table if not exists public.places (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'memory' check (kind in ('memory', 'wish')),
  title text not null,
  lat double precision not null,
  lng double precision not null,
  visited_on date,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

-- Hodnocení 1–10, každý má své
create table if not exists public.ratings (
  place_id uuid not null references public.places on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  score int not null check (score between 1 and 10),
  updated_at timestamptz not null default now(),
  primary key (place_id, user_id)
);

-- Komentáře
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places on delete cascade,
  user_id uuid default auth.uid() references auth.users on delete set null,
  body text not null,
  created_at timestamptz not null default now()
);

-- Fotky (samotné soubory jsou v úložišti "photos")
create table if not exists public.photos (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places on delete cascade,
  path text not null,
  taken_at timestamptz,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);


-- Členové: přístup mají jen PRVNÍ DVA zaregistrované účty (vy dva)
create table if not exists public.members (
  user_id uuid primary key references auth.users on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where user_id = auth.uid());
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.members) < 2 then
    insert into public.members (user_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end $$;

drop trigger if exists spicy_on_auth_user_created on auth.users;
create trigger spicy_on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

-- kdyby už nějaké účty existovaly, vezmou se první dva
insert into public.members (user_id)
select id from auth.users
where (select count(*) from public.members) = 0
order by created_at limit 2
on conflict do nothing;

alter table public.members enable row level security;
drop policy if exists "members read" on public.members;
create policy "members read" on public.members for select to authenticated
  using (user_id = auth.uid() or public.is_member());

-- Zabezpečení: data vidí jen členové (vy dva)
alter table public.profiles enable row level security;
alter table public.places   enable row level security;
alter table public.ratings  enable row level security;
alter table public.comments enable row level security;
alter table public.photos   enable row level security;

drop policy if exists "profiles read" on public.profiles;
drop policy if exists "profiles own"  on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated using (public.is_member());
create policy "profiles own"  on public.profiles for all to authenticated
  using (id = auth.uid() and public.is_member()) with check (id = auth.uid() and public.is_member());

drop policy if exists "places couple" on public.places;
create policy "places couple" on public.places for all to authenticated using (public.is_member()) with check (public.is_member());

drop policy if exists "photos couple" on public.photos;
create policy "photos couple" on public.photos for all to authenticated using (public.is_member()) with check (public.is_member());

drop policy if exists "comments read" on public.comments;
drop policy if exists "comments own"  on public.comments;
create policy "comments read" on public.comments for select to authenticated using (public.is_member());
create policy "comments own"  on public.comments for all to authenticated
  using (user_id = auth.uid() and public.is_member()) with check (user_id = auth.uid() and public.is_member());

drop policy if exists "ratings read" on public.ratings;
drop policy if exists "ratings own"  on public.ratings;
create policy "ratings read" on public.ratings for select to authenticated using (public.is_member());
create policy "ratings own"  on public.ratings for all to authenticated
  using (user_id = auth.uid() and public.is_member()) with check (user_id = auth.uid() and public.is_member());

-- Úložiště fotek (soukromé)
insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists "photos bucket read"   on storage.objects;
drop policy if exists "photos bucket insert" on storage.objects;
drop policy if exists "photos bucket delete" on storage.objects;
create policy "photos bucket read"   on storage.objects for select to authenticated using (bucket_id = 'photos' and public.is_member());
create policy "photos bucket insert" on storage.objects for insert to authenticated with check (bucket_id = 'photos' and public.is_member());
create policy "photos bucket delete" on storage.objects for delete to authenticated using (bucket_id = 'photos' and public.is_member());

-- Živá synchronizace mezi telefony
do $$
declare t text;
begin
  foreach t in array array['profiles','places','ratings','comments','photos'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;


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


-- spicybckt – typ místa "date" (zelené špendlíky); lze spustit opakovaně

alter table public.places drop constraint if exists places_kind_check;
alter table public.places add constraint places_kind_check
  check (kind in ('memory', 'wish', 'date'));

-- Bucket list: "Chceme jet" splněno, jakmile se špendlík změní na vzpomínku NEBO date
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

  update bucket_items set title = new.title
    where place_id = new.id and category = 'misto' and title is distinct from new.title;
  if old.kind = 'wish' and new.kind <> 'wish' then
    update bucket_items set done_at = coalesce(done_at, now())
      where place_id = new.id and category = 'misto';
  elsif old.kind <> 'wish' and new.kind = 'wish' then
    update bucket_items set done_at = null
      where place_id = new.id and category = 'misto';
    if not exists (select 1 from bucket_items where place_id = new.id and category = 'misto') then
      insert into bucket_items (title, category, place_id, created_by)
      values (new.title, 'misto', new.id, new.created_by);
    end if;
  end if;
  return new;
end $$;


-- spicybckt – restaurace (modré špendlíky) a odkaz na restauraci; lze spustit opakovaně

alter table public.places drop constraint if exists places_kind_check;
alter table public.places add constraint places_kind_check
  check (kind in ('memory', 'wish', 'date', 'restaurant'));

-- Vzpomínka nebo date může odkazovat na restauraci (jiný špendlík)
alter table public.places
  add column if not exists restaurant_id uuid references public.places(id) on delete set null;


-- spicybckt – typ místa "spicy" (Spicy time, oranžové špendlíky); lze spustit opakovaně
alter table public.places drop constraint if exists places_kind_check;
alter table public.places add constraint places_kind_check
  check (kind in ('memory', 'wish', 'date', 'restaurant', 'spicy'));


-- spicybckt – víc označení u jednoho místa (např. Date + Restaurace + Spicy time); lze spustit opakovaně
alter table public.places add column if not exists tags text[] not null default '{}';

-- stávající místa dostanou svoje dosavadní označení
update public.places set tags = array[kind] where coalesce(array_length(tags, 1), 0) = 0;

alter table public.places drop constraint if exists places_tags_check;
alter table public.places add constraint places_tags_check
  check (tags <@ array['memory', 'wish', 'date', 'restaurant', 'spicy']::text[]);
-- sloupec "kind" zůstává jako hlavní označení (Chceme jet má přednost), podle něj se řídí bucket list
