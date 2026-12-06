-- spicybckt – víc označení u jednoho místa (např. Date + Restaurace + Spicy time); lze spustit opakovaně
alter table public.places add column if not exists tags text[] not null default '{}';

-- stávající místa dostanou svoje dosavadní označení
update public.places set tags = array[kind] where coalesce(array_length(tags, 1), 0) = 0;

alter table public.places drop constraint if exists places_tags_check;
alter table public.places add constraint places_tags_check
  check (tags <@ array['memory', 'wish', 'date', 'restaurant', 'spicy']::text[]);
-- sloupec "kind" zůstává jako hlavní označení (Chceme jet má přednost), podle něj se řídí bucket list
