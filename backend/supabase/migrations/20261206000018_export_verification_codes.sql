-- AttendSure: one-time access codes for decrypting PDF exports.
-- Run after 20261206000017_drop_cancel_registration.sql. Safe to re-run.
--
-- Before a PDF export, the person at the keyboard verifies a @ua.edu.ph Google account (a direct OAuth
-- flow, separate from the admin's Supabase session) and receives a single-use code by email. Only the
-- SHA-256 of the code is stored. Read and written by the server (service_role) only: RLS is on and
-- there are no policies, so anon and authenticated clients can't see or touch any row.

create table if not exists public.export_verification_codes (
  id                uuid primary key default gen_random_uuid(),
  staff_profile_id  uuid not null references public.profiles(id) on delete cascade,
  verified_email    text not null,
  verified_name     text not null,
  code_hash         text not null,
  attempts          integer not null default 0,
  expires_at        timestamptz not null,
  used_at           timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists export_verification_codes_staff_idx
  on public.export_verification_codes (staff_profile_id, created_at desc);

alter table public.export_verification_codes enable row level security;
revoke all on public.export_verification_codes from anon, authenticated;
