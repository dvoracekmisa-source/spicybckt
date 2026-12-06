-- spicybckt – typ místa "spicy" (Spicy time, oranžové špendlíky); lze spustit opakovaně
alter table public.places drop constraint if exists places_kind_check;
alter table public.places add constraint places_kind_check
  check (kind in ('memory', 'wish', 'date', 'restaurant', 'spicy'));
