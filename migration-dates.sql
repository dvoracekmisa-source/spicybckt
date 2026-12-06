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
