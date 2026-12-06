-- spicybckt – restaurace (modré špendlíky) a odkaz na restauraci; lze spustit opakovaně

alter table public.places drop constraint if exists places_kind_check;
alter table public.places add constraint places_kind_check
  check (kind in ('memory', 'wish', 'date', 'restaurant'));

-- Vzpomínka nebo date může odkazovat na restauraci (jiný špendlík)
alter table public.places
  add column if not exists restaurant_id uuid references public.places(id) on delete set null;
