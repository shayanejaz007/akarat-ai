-- 0026_clean_text.sql
--
-- Additive and safe to re-run. Review, then apply in the SQL Editor.
--
--   1. Listing titles never keep invisible direction marks (U+202A–202E,
--      U+2066–2069). Text pasted from another app can carry them, and on a
--      page they only shuffle the words: two live listings had titles like
--      "مساحة 150 م" wrapped in doubled marks. A trigger strips them on every save, from the
--      website, the app or the admin panel alike, and the rows that have
--      them now are cleaned once. Descriptions live in the gzipped payload,
--      which SQL cannot read; the website and the app strip them there when
--      they read and save a listing.
--
--   2. One spelling for Amman and Madaba in Arabic: عمّان and مادبا, as the
--      governorates already have them and as Jordan writes them. The other
--      spellings (عمان, مأدبا) stay as search aliases, so typing either finds
--      the place. Matches data/market.js and data/locations.js.

/* ── 1. No direction marks in titles ───────────────────────────────── */

create or replace function public.strip_direction_marks()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.title_en := regexp_replace(new.title_en, E'[\u202A-\u202E\u2066-\u2069]', '', 'g');
  new.title_ar := regexp_replace(new.title_ar, E'[\u202A-\u202E\u2066-\u2069]', '', 'g');
  return new;
end;
$$;

drop trigger if exists properties_strip_direction_marks on public.properties;
create trigger properties_strip_direction_marks
  before insert or update of title_en, title_ar on public.properties
  for each row execute function public.strip_direction_marks();

-- The rows that have them now (the trigger above does the stripping).
update public.properties
   set title_en = title_en, title_ar = title_ar
 where title_en ~ E'[\u202A-\u202E\u2066-\u2069]'
    or title_ar ~ E'[\u202A-\u202E\u2066-\u2069]';

/* ── 2. عمّان and مادبا ─────────────────────────────────────────────── */

update public.cities
   set name_ar = 'عمّان',
       aliases = array(select distinct unnest(array_remove(aliases, 'عمّان') || array['عمان']))
 where id = 'amman';

update public.cities
   set name_ar = 'مادبا',
       aliases = array(select distinct unnest(array_remove(aliases, 'مادبا') || array['مأدبا']))
 where id = 'madaba';

update public.neighborhoods
   set name_ar = 'جبل عمّان',
       aliases = array(select distinct unnest(aliases || array['جبل عمان']))
 where id = 'jabalamman';

update public.neighborhoods
   set name_ar = 'وسط مادبا',
       aliases = array(select distinct unnest(aliases || array['وسط مأدبا']))
 where id = 'madabacentre';

update public.neighborhoods
   set name_ar = 'مخيم مادبا',
       aliases = array(select distinct unnest(aliases || array['مخيم مأدبا']))
 where id = 'mukhayyam-madaba';
