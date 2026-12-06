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
