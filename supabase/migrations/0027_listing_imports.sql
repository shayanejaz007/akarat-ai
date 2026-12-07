-- 0027_listing_imports.sql
--
-- Additive and safe to re-run. Review, then apply in the SQL Editor.
--
--   1. listing_imports: one row for every listing the admin panel brought
--      over from another platform (Admin → Import listing). It records where
--      the listing came from, who advertised it, and when the admin
--      confirmed the advertiser agreed to it being on Akarat.ai: the panel
--      refuses to import without that confirmation. (source,
--      source_listing_id) is unique, so the same OpenSooq listing cannot be
--      imported twice by accident.
--
--   2. admin_settings: small values the admin panel keeps, starting with
--      house_account_id, the "Akarat.ai" account every imported listing
--      belongs to. The panel creates that account the first time it imports.
--
-- Both are private: no policies, so only the service role (the admin panel's
-- server routes) can read or write them.

/* ── 1. Imports ─────────────────────────────────────────────────────── */

create table if not exists public.listing_imports (
  id                    uuid primary key default gen_random_uuid(),
  property_id           uuid references public.properties (id) on delete set null,
  source                text not null check (source in ('opensooq', 'facebook', 'other')),
  source_url            text check (source_url is null or char_length(source_url) <= 2000),
  source_listing_id     text check (source_listing_id is null or char_length(source_listing_id) <= 120),
  advertiser_name       text check (advertiser_name is null or char_length(advertiser_name) <= 160),
  advertiser_phone      text check (advertiser_phone is null or char_length(advertiser_phone) <= 40),
  consent_confirmed_at  timestamptz not null,
  consent_note          text check (consent_note is null or char_length(consent_note) <= 1000),
  created_at            timestamptz not null default now()
);

create unique index if not exists listing_imports_source_idx
  on public.listing_imports (source, source_listing_id)
  where source_listing_id is not null;
create index if not exists listing_imports_property_idx on public.listing_imports (property_id);
create index if not exists listing_imports_created_idx on public.listing_imports (created_at desc);

alter table public.listing_imports enable row level security;
revoke all on public.listing_imports from public, anon, authenticated;
grant all on public.listing_imports to service_role;

/* ── 2. Admin settings ──────────────────────────────────────────────── */

create table if not exists public.admin_settings (
  key         text primary key check (key ~ '^[a-z0-9_]{1,60}$'),
  value       text,
  updated_at  timestamptz not null default now()
);

alter table public.admin_settings enable row level security;
revoke all on public.admin_settings from public, anon, authenticated;
grant all on public.admin_settings to service_role;
