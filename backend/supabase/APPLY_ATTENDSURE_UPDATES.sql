-- =============================================================================
-- AttendSure: ALL database updates since the initial schema, in one file.
--
-- HOW TO RUN: Supabase Dashboard -> SQL Editor -> New query -> paste this whole
-- file -> Run. Safe to run more than once. Runs as one transaction: if anything
-- fails, nothing is changed.
--
-- Contains, in order: 20261019000003, 20261019000004, 20261019000005, 20261108000006, 20261108000007,
-- 20261108000008, 20261110000009, 20261112000010, 20261201000011, 20261205000012, 20261206000013,
-- 20261206000015, 20261206000016, 20261206000017, 20261206000018, 20261210000019.
-- Not included: 20261206000014 (a one-off data fix; run it on its own only if old time-in passes
-- still show a stale expiry).
-- =============================================================================
begin;

-- ----------------------------------------------------------------------------
-- 20261019000003_student_accounts_event_delete.sql
-- ----------------------------------------------------------------------------
-- AttendSure: student accounts, event deletion, 10-digit student IDs.
-- Run after 20261017000001_schema.sql and 20261017000002_functions_rls.sql.

-- ---------------------------------------------------------------------------
-- 1. Student accounts: one verified student ID per profile.
--    Stores only the keyed HMAC digest (same as registrations), never the raw ID.
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists student_id_digest text unique;
create index if not exists registrations_student_digest_idx
  on public.registrations (student_id_lookup_digest);

-- ---------------------------------------------------------------------------
-- 2. Audit logs stay append-only, but may drop a reference to a deleted
--    event/registration/profile (ON DELETE SET NULL). Content stays immutable.
-- ---------------------------------------------------------------------------
create or replace function public.prevent_audit_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and new.id = old.id
     and new.action = old.action
     and new.reason is not distinct from old.reason
     and new.metadata = old.metadata
     and new.created_at = old.created_at
     and (new.event_id is not distinct from old.event_id or new.event_id is null)
     and (new.registration_id is not distinct from old.registration_id or new.registration_id is null)
     and (new.actor_user_id is not distinct from old.actor_user_id or new.actor_user_id is null)
  then
    return new; -- referential cleanup only
  end if;
  raise exception 'audit logs are append-only';
end $$;

-- ---------------------------------------------------------------------------
-- 3. Delete an event and everything attached to it, atomically, with an audit record.
-- ---------------------------------------------------------------------------
create or replace function public.delete_event(p_event_id uuid, p_actor uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ev public.events;
  n_reg int;
  n_att int;
begin
  if p_reason is null or char_length(trim(p_reason)) < 5 then
    return jsonb_build_object('ok', false, 'code', 'REASON_REQUIRED');
  end if;
  select * into ev from public.events where id = p_event_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  select count(*) into n_reg from public.registrations where event_id = p_event_id;
  select count(*) into n_att from public.attendance_records
   where event_id = p_event_id and time_in_at is not null;

  -- Written first with event_id NULL so the record survives the deletion.
  insert into public.attendance_audit_logs(event_id, actor_user_id, action, reason, metadata)
  values (null, p_actor, 'event.deleted', trim(p_reason), jsonb_build_object(
    'event_id', ev.id, 'name', ev.name, 'starts_at', ev.starts_at,
    'registrations', n_reg, 'attended', n_att));

  -- Credentials and attendance cascade from registrations; scans cascade from the event.
  delete from public.registrations where event_id = p_event_id;
  delete from public.events where id = p_event_id;

  return jsonb_build_object('ok', true, 'registrations', n_reg, 'attended', n_att);
end $$;

revoke all on function public.delete_event(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.delete_event(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Student ID format: 2021-00195 → 2021001955 (10 digits: year + 6-digit number).
--    Only events still using the old built-in default are migrated.
-- ---------------------------------------------------------------------------
alter table public.events alter column student_id_pattern set default '^[0-9]{10}$';
alter table public.events alter column student_id_hint set default 'Format: 2021001955 (10 digits, no dash)';
update public.events
   set student_id_pattern = '^[0-9]{10}$',
       student_id_hint = 'Format: 2021001955 (10 digits, no dash)'
 where student_id_pattern in ('^[0-9]{4}-[0-9]{5}$', '^[0-9]{4}-[0-9]{6}$');

-- ----------------------------------------------------------------------------
-- 20261019000004_student_registration_ownership.sql
-- ----------------------------------------------------------------------------
-- AttendSure: per-registration ownership for student accounts.
-- Run after 20261019000003_student_accounts_event_delete.sql. Safe to re-run.
--
-- An account sees only registrations it created, or proved with that registration's
-- own reference code (registrations.linked_profile_id). Matching on student ID alone
-- would let anyone who registers with another student's ID see and use their passes.

do $$
begin
  -- The unique constraint only exists before this migration has run, so the one-time
  -- cleanup below never repeats (re-running must not wipe links made since).
  if exists (select 1 from pg_constraint where conname = 'profiles_student_id_digest_key') then
    -- The first version of student signup linked every registration sharing the student ID.
    -- Which one was actually proven isn't recorded, so clear them; students re-add a
    -- registration from their dashboard with its reference code (one step).
    update public.registrations set linked_profile_id = null where linked_profile_id is not null;

    -- The digest stays on the profile to keep IDs consistent, but is no longer unique:
    -- an impostor claiming an ID first must not lock out the real student.
    alter table public.profiles drop constraint profiles_student_id_digest_key;
  end if;
end $$;

create index if not exists profiles_student_id_digest_idx on public.profiles (student_id_digest);
create index if not exists registrations_linked_profile_idx on public.registrations (linked_profile_id);

-- ----------------------------------------------------------------------------
-- 20261019000005_student_profiles.sql
-- ----------------------------------------------------------------------------
-- AttendSure: student profiles independent of events.
-- Run after 20261019000004_student_registration_ownership.sql.
--
-- Students sign up once with their details; registering for an event then takes one tap.
-- Name and student ID are stored 3DES-encrypted (same envelope as registrations);
-- student_id_digest (added in 000003) is the keyed HMAC used for matching.

alter table public.profiles
  add column if not exists full_name_encrypted  text,
  add column if not exists student_id_encrypted text,
  add column if not exists section              text check (char_length(section) <= 40),
  add column if not exists year_level           text check (char_length(year_level) <= 20),
  add column if not exists department           text check (char_length(department) <= 120);

-- Student ID format: 10 digits, e.g. 2020001234.
alter table public.events alter column student_id_pattern set default '^[0-9]{10}$';
alter table public.events alter column student_id_hint set default 'e.g. 2020001234 (10 digits, no dash)';
update public.events
   set student_id_pattern = '^[0-9]{10}$',
       student_id_hint = 'e.g. 2020001234 (10 digits, no dash)'
 where student_id_pattern in ('^[0-9]{4}-[0-9]{5}$', '^[0-9]{4}-[0-9]{6}$', '^[0-9]{10}$');

-- ----------------------------------------------------------------------------
-- 20261108000006_performance_indexes.sql
-- ----------------------------------------------------------------------------
-- AttendSure: composite indexes for hot filtered + sorted reads (idempotent).

-- Landing page / student dashboard: published events ordered by start time.
create index if not exists events_status_starts_idx
  on public.events (status, starts_at);

-- Admin participant list and CSV export: one event's registrations by registration time.
create index if not exists registrations_event_registered_idx
  on public.registrations (event_id, registered_at desc);

-- Decrypt page "Recent decryptions" and other per-action audit lookups.
create index if not exists audit_action_created_idx
  on public.attendance_audit_logs (action, created_at desc);

-- ----------------------------------------------------------------------------
-- 20261108000007_fixed_registration_rules.sql
-- ----------------------------------------------------------------------------
-- AttendSure: every event uses a 10-digit student ID and requires a school email.
-- The app enforces both regardless of stored values; this keeps the stored data consistent.
alter table public.events alter column student_id_pattern set default '^[0-9]{10}$';
alter table public.events alter column required_fields set default '{"department":true,"year_level":true,"email":true}'::jsonb;
update public.events
   set student_id_pattern = '^[0-9]{10}$',
       required_fields = coalesce(required_fields, '{}'::jsonb) || '{"email": true}'::jsonb
 where student_id_pattern is distinct from '^[0-9]{10}$'
    or coalesce((required_fields ->> 'email')::boolean, false) = false;

-- ----------------------------------------------------------------------------
-- 20261108000008_google_display_name.sql
-- ----------------------------------------------------------------------------
-- Google sign-in sends the name as full_name / name (not display_name): use it for new students'
-- display name instead of falling back to the email's local part.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (auth_user_id, display_name, role)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data->>'display_name',
      new.raw_user_meta_data->>'full_name',
      new.raw_user_meta_data->>'name',
      split_part(new.email, '@', 1)
    ),
    'student'
  )
  on conflict (auth_user_id) do nothing;
  return new;
end $$;

-- ----------------------------------------------------------------------------
-- 20261110000009_role_in_app_metadata.sql
-- ----------------------------------------------------------------------------
-- Mirror profiles.role into auth.users.raw_app_meta_data.role so the sign-in response (and its JWT)
-- already carries the role: the sign-in form can reject the wrong portal without a second
-- round trip to `profiles`. app_metadata is not user-writable. profiles.role stays the
-- source of truth for every authorization decision on the server.
create or replace function public.sync_role_to_app_metadata() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update auth.users
     set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', new.role)
   where id = new.auth_user_id
     and (raw_app_meta_data->>'role') is distinct from new.role;
  return new;
end $$;

revoke all on function public.sync_role_to_app_metadata() from public, anon, authenticated;

drop trigger if exists profiles_sync_role on public.profiles;
create trigger profiles_sync_role
  after insert or update of role on public.profiles
  for each row execute function public.sync_role_to_app_metadata();

-- Backfill existing accounts.
update auth.users u
   set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', p.role)
  from public.profiles p
 where p.auth_user_id = u.id
   and (u.raw_app_meta_data->>'role') is distinct from p.role;

-- ----------------------------------------------------------------------------
-- 20261112000010_rename_nursing_department.sql
-- ----------------------------------------------------------------------------
-- The College of Nursing is now the College of Nursing and Pharmacy. Fold the old name into
-- the new one so reports group them as a single department.
update public.registrations
   set department = 'College of Nursing and Pharmacy'
 where lower(btrim(department)) = 'college of nursing';

update public.profiles
   set department = 'College of Nursing and Pharmacy'
 where lower(btrim(department)) = 'college of nursing';

-- ----------------------------------------------------------------------------
-- 20261201000011_time_in_qr_ttl.sql
-- ----------------------------------------------------------------------------
-- Time-in QR codes become short-lived like time-out ones: students generate
-- them on demand during the time-in window, valid for time_in_qr_ttl_seconds.

alter table public.events
  add column if not exists time_in_qr_ttl_seconds integer not null default 900
    check (time_in_qr_ttl_seconds between 60 and 86400);

-- Registration no longer issues a non-expiring time-in credential.
-- p_time_in_cred_id / p_time_in_token_hash are kept (unused) so existing callers keep working.
create or replace function public.register_participant(
  p_event_id uuid,
  p_reference_code text,
  p_access_token_hash text,
  p_name_enc text,
  p_student_id_enc text,
  p_email_enc text,
  p_lookup_digest text,
  p_section text,
  p_year_level text,
  p_department text,
  p_time_in_cred_id uuid,
  p_time_in_token_hash text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ev public.events;
  n int;
  reg_id uuid;
begin
  select * into ev from public.events where id = p_event_id for update;
  if not found or ev.status <> 'published' then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_AVAILABLE');
  end if;
  if now() < ev.registration_opens_at or now() >= ev.registration_closes_at then
    return jsonb_build_object('ok', false, 'code', 'REGISTRATION_CLOSED');
  end if;
  if exists (select 1 from public.registrations
             where event_id = p_event_id and student_id_lookup_digest = p_lookup_digest) then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_REGISTRATION');
  end if;
  select count(*) into n from public.registrations
   where event_id = p_event_id and registration_status = 'registered';
  if n >= ev.capacity then
    return jsonb_build_object('ok', false, 'code', 'EVENT_FULL');
  end if;

  insert into public.registrations(
    event_id, reference_code, access_token_hash, participant_name_encrypted,
    student_id_encrypted, email_encrypted, student_id_lookup_digest,
    section, year_level, department)
  values (p_event_id, p_reference_code, p_access_token_hash, p_name_enc,
    p_student_id_enc, p_email_enc, p_lookup_digest,
    p_section, p_year_level, p_department)
  returning id into reg_id;

  insert into public.attendance_records(registration_id, event_id) values (reg_id, p_event_id);

  return jsonb_build_object('ok', true, 'code', 'REGISTERED', 'registration_id', reg_id);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'code', 'DUPLICATE_REGISTRATION');
end $$;

-- p_self = true: participant self-service, only within the action's window.
-- Both actions now expire after the event's per-action TTL.
create or replace function public.issue_credential(
  p_registration_id uuid,
  p_action text,
  p_cred_id uuid,
  p_token_hash text,
  p_issued_by uuid,
  p_self boolean,
  p_reason text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  reg public.registrations;
  ev public.events;
  att public.attendance_records;
  exp timestamptz;
  revoked int;
begin
  select * into reg from public.registrations where id = p_registration_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_REGISTERED'); end if;
  if reg.registration_status <> 'registered' then
    return jsonb_build_object('ok', false, 'code', 'REGISTRATION_CANCELLED');
  end if;
  select * into ev from public.events where id = reg.event_id;
  if ev.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'EVENT_CANCELLED'); end if;
  select * into att from public.attendance_records where registration_id = reg.id;

  if p_action = 'time_in' then
    if not ev.allow_time_in then return jsonb_build_object('ok', false, 'code', 'ACTION_DISABLED'); end if;
    if att.time_in_at is not null then return jsonb_build_object('ok', false, 'code', 'ALREADY_TIMED_IN'); end if;
    if p_self and (now() < ev.time_in_opens_at or now() >= ev.time_in_closes_at) then
      return jsonb_build_object('ok', false, 'code', 'OUTSIDE_WINDOW');
    end if;
    exp := now() + make_interval(secs => ev.time_in_qr_ttl_seconds);
  elsif p_action = 'time_out' then
    if not ev.allow_time_out then return jsonb_build_object('ok', false, 'code', 'ACTION_DISABLED'); end if;
    if att.time_in_at is null and ev.allow_time_in then
      return jsonb_build_object('ok', false, 'code', 'NOT_TIMED_IN');
    end if;
    if att.time_out_at is not null then return jsonb_build_object('ok', false, 'code', 'ALREADY_TIMED_OUT'); end if;
    if p_self and (now() < coalesce(ev.time_out_opens_at, ev.starts_at)
                   or now() >= coalesce(ev.time_out_closes_at, ev.ends_at + interval '2 hours')) then
      return jsonb_build_object('ok', false, 'code', 'OUTSIDE_WINDOW');
    end if;
    exp := now() + make_interval(secs => ev.time_out_qr_ttl_seconds);
  else
    return jsonb_build_object('ok', false, 'code', 'INVALID_ACTION');
  end if;

  update public.qr_credentials
     set revoked_at = now(), revoked_reason = coalesce(p_reason, 'superseded')
   where registration_id = reg.id and action = p_action and used_at is null and revoked_at is null;
  get diagnostics revoked = row_count;

  insert into public.qr_credentials(id, registration_id, event_id, action, token_hash, expires_at, issued_by)
  values (p_cred_id, reg.id, reg.event_id, p_action, p_token_hash, exp, p_issued_by);

  if not p_self then
    insert into public.attendance_audit_logs(event_id, registration_id, actor_user_id, action, reason, metadata)
    values (reg.event_id, reg.id, p_issued_by, 'credential.reissued', p_reason,
            jsonb_build_object('credential_action', p_action, 'revoked_count', revoked, 'credential_id', p_cred_id));
  end if;

  return jsonb_build_object('ok', true, 'code', 'ISSUED', 'expires_at', exp, 'revoked_count', revoked);
end $$;

-- Retire time-in QRs issued at registration (they never expired, and may have been saved to photos).
update public.qr_credentials
   set expires_at = now()
 where action = 'time_in' and expires_at is null and used_at is null and revoked_at is null;

-- ----------------------------------------------------------------------------
-- 20261205000012_private_student_display_name.sql
-- ----------------------------------------------------------------------------
-- A student's name lives only encrypted (profiles.full_name_encrypted, 3DES). New accounts no longer
-- copy Google's name into profiles.display_name; the app reads it from the signed-in user's own
-- auth metadata at onboarding and stores it encrypted. Every new profile starts as a student, so
-- display_name starts empty; staff names are set when the account is promoted (create_admin.sql).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (auth_user_id, display_name, role)
  values (new.id, null, 'student')
  on conflict (auth_user_id) do nothing;
  return new;
end $$;

-- Clear names already copied into student profiles. Staff display names are kept.
update public.profiles
   set display_name = null
 where role = 'student'
   and display_name is not null;

-- ----------------------------------------------------------------------------
-- 20261206000013_time_in_pass_at_registration.sql
-- ----------------------------------------------------------------------------
-- The pass is issued at registration, but its validity only starts counting when time-in opens:
--   expires_at = greatest(now(), time_in_opens_at) + time_in_qr_ttl_seconds
-- Scanning is unchanged: process_scan -> _apply_attendance still rejects a time-in scan before
-- time_in_opens_at (OUTSIDE_WINDOW), so an early pass can't be used before the doors open.
-- Time-out passes are unchanged: only after time-in is recorded, only within the time-out window.

create or replace function public.register_participant(
  p_event_id uuid,
  p_reference_code text,
  p_access_token_hash text,
  p_name_enc text,
  p_student_id_enc text,
  p_email_enc text,
  p_lookup_digest text,
  p_section text,
  p_year_level text,
  p_department text,
  p_time_in_cred_id uuid,
  p_time_in_token_hash text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ev public.events;
  n int;
  reg_id uuid;
begin
  select * into ev from public.events where id = p_event_id for update;
  if not found or ev.status <> 'published' then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_AVAILABLE');
  end if;
  if now() < ev.registration_opens_at or now() >= ev.registration_closes_at then
    return jsonb_build_object('ok', false, 'code', 'REGISTRATION_CLOSED');
  end if;
  if exists (select 1 from public.registrations
             where event_id = p_event_id and student_id_lookup_digest = p_lookup_digest) then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_REGISTRATION');
  end if;
  select count(*) into n from public.registrations
   where event_id = p_event_id and registration_status = 'registered';
  if n >= ev.capacity then
    return jsonb_build_object('ok', false, 'code', 'EVENT_FULL');
  end if;

  insert into public.registrations(
    event_id, reference_code, access_token_hash, participant_name_encrypted,
    student_id_encrypted, email_encrypted, student_id_lookup_digest,
    section, year_level, department)
  values (p_event_id, p_reference_code, p_access_token_hash, p_name_enc,
    p_student_id_enc, p_email_enc, p_lookup_digest,
    p_section, p_year_level, p_department)
  returning id into reg_id;

  insert into public.attendance_records(registration_id, event_id) values (reg_id, p_event_id);

  -- The time-in pass, issued now; its validity window starts when time-in opens (no point issuing
  -- one once time-in has closed).
  if ev.allow_time_in and p_time_in_cred_id is not null and p_time_in_token_hash is not null
     and now() < ev.time_in_closes_at then
    insert into public.qr_credentials(id, registration_id, event_id, action, token_hash, expires_at, issued_by)
    values (p_time_in_cred_id, reg_id, p_event_id, 'time_in', p_time_in_token_hash,
            greatest(now(), ev.time_in_opens_at) + make_interval(secs => ev.time_in_qr_ttl_seconds), null);
  end if;

  return jsonb_build_object('ok', true, 'code', 'REGISTERED', 'registration_id', reg_id);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'code', 'DUPLICATE_REGISTRATION');
end $$;

-- issue_credential: same as 20261201000011, except a self-issued time-in pass may also be requested
-- before time-in opens (students registered before this migration had no pass yet); it then follows
-- the same rule as at registration: valid from time-in opening for time_in_qr_ttl_seconds.
create or replace function public.issue_credential(
  p_registration_id uuid,
  p_action text,
  p_cred_id uuid,
  p_token_hash text,
  p_issued_by uuid,
  p_self boolean,
  p_reason text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  reg public.registrations;
  ev public.events;
  att public.attendance_records;
  exp timestamptz;
  revoked int;
begin
  select * into reg from public.registrations where id = p_registration_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_REGISTERED'); end if;
  if reg.registration_status <> 'registered' then
    return jsonb_build_object('ok', false, 'code', 'REGISTRATION_CANCELLED');
  end if;
  select * into ev from public.events where id = reg.event_id;
  if ev.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'EVENT_CANCELLED'); end if;
  select * into att from public.attendance_records where registration_id = reg.id;

  if p_action = 'time_in' then
    if not ev.allow_time_in then return jsonb_build_object('ok', false, 'code', 'ACTION_DISABLED'); end if;
    if att.time_in_at is not null then return jsonb_build_object('ok', false, 'code', 'ALREADY_TIMED_IN'); end if;
    if p_self and now() >= ev.time_in_closes_at then
      return jsonb_build_object('ok', false, 'code', 'OUTSIDE_WINDOW');
    end if;
    exp := greatest(now(), ev.time_in_opens_at) + make_interval(secs => ev.time_in_qr_ttl_seconds);
  elsif p_action = 'time_out' then
    if not ev.allow_time_out then return jsonb_build_object('ok', false, 'code', 'ACTION_DISABLED'); end if;
    if att.time_in_at is null and ev.allow_time_in then
      return jsonb_build_object('ok', false, 'code', 'NOT_TIMED_IN');
    end if;
    if att.time_out_at is not null then return jsonb_build_object('ok', false, 'code', 'ALREADY_TIMED_OUT'); end if;
    if p_self and (now() < coalesce(ev.time_out_opens_at, ev.starts_at)
                   or now() >= coalesce(ev.time_out_closes_at, ev.ends_at + interval '2 hours')) then
      return jsonb_build_object('ok', false, 'code', 'OUTSIDE_WINDOW');
    end if;
    exp := now() + make_interval(secs => ev.time_out_qr_ttl_seconds);
  else
    return jsonb_build_object('ok', false, 'code', 'INVALID_ACTION');
  end if;

  update public.qr_credentials
     set revoked_at = now(), revoked_reason = coalesce(p_reason, 'superseded')
   where registration_id = reg.id and action = p_action and used_at is null and revoked_at is null;
  get diagnostics revoked = row_count;

  insert into public.qr_credentials(id, registration_id, event_id, action, token_hash, expires_at, issued_by)
  values (p_cred_id, reg.id, reg.event_id, p_action, p_token_hash, exp, p_issued_by);

  if not p_self then
    insert into public.attendance_audit_logs(event_id, registration_id, actor_user_id, action, reason, metadata)
    values (reg.event_id, reg.id, p_issued_by, 'credential.reissued', p_reason,
            jsonb_build_object('credential_action', p_action, 'revoked_count', revoked, 'credential_id', p_cred_id));
  end if;

  return jsonb_build_object('ok', true, 'code', 'ISSUED', 'expires_at', exp, 'revoked_count', revoked);
end $$;

-- ----------------------------------------------------------------------------
-- 20261206000015_participant_list_view.sql
-- ----------------------------------------------------------------------------
-- Order the admin Participants list by attendance progress across all pages.
-- PostgREST can only order by a parent's own columns, not by an embedded attendance_records column,
-- so the list reads this view: one row per registration with its attendance flattened in and a
-- status_rank to sort on (1 Completed, 2 Timed in, 3 Not arrived, 4 Cancelled).
-- security_invoker: the view applies the caller's RLS on registrations / attendance_records instead of
-- the owner's, and only the server (service role) may read it.

create or replace view public.participant_list_view
with (security_invoker = true) as
select
  r.id,
  r.event_id,
  r.reference_code,
  r.participant_name_encrypted,
  r.student_id_encrypted,
  r.student_id_lookup_digest,
  r.section,
  r.year_level,
  r.department,
  r.registration_status,
  r.registered_at,
  a.time_in_at,
  a.time_out_at,
  a.status as attendance_status,
  case
    when r.registration_status = 'cancelled' then 4
    when a.status = 'completed' then 1
    when a.status = 'checked_in' then 2
    else 3 -- 'absent', or no attendance record yet
  end as status_rank
from public.registrations r
left join public.attendance_records a on a.registration_id = r.id;

revoke all on public.participant_list_view from anon, authenticated;
grant select on public.participant_list_view to service_role;

-- ----------------------------------------------------------------------------
-- 20261206000016_backfill_legacy_department.sql
-- ----------------------------------------------------------------------------
-- backfill the retired "College of Nursing and Pharmacy" (and missing) departments.
--
-- 20261112000010 folded every department into the combined college, which no longer exists: the
-- department filters and CSV exports match "College of Nursing" / "College of Pharmacy" only, so those
-- registrations and profiles were invisible to them. The college follows from the section:
--   BSN-*            -> College of Nursing
--   PHARMA-*, BSP-*  -> College of Pharmacy
-- Rows whose section matches neither keep their value (reported below) and are fixed by hand.

-- One rule for the backfill and the trigger below. NULL when the section doesn't identify a college.
create or replace function public.department_for_section(p_section text)
returns text language sql immutable set search_path = public as $$
  select case
    when upper(btrim(p_section)) like 'BSN-%' then 'College of Nursing'
    when upper(btrim(p_section)) like 'PHARMA-%' or upper(btrim(p_section)) like 'BSP-%' then 'College of Pharmacy'
  end
$$;

update public.registrations
   set department = public.department_for_section(section)
 where (department is null or lower(btrim(department)) = 'college of nursing and pharmacy')
   and public.department_for_section(section) is not null;

update public.profiles
   set department = public.department_for_section(section)
 where (department is null or lower(btrim(department)) = 'college of nursing and pharmacy')
   and public.department_for_section(section) is not null;

-- Never store the combined college again, whatever writes it (old app version, SQL, RPC): resolve it from
-- the section. When the section doesn't say, an update keeps the previous value (so re-running
-- 20261112000010 can't wipe a real college) and an insert stores none. Only fires when department/section
-- is written, so unrelated updates (cancelling, linking) are untouched and never fail.
create or replace function public._resolve_legacy_department()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.department is not null and lower(btrim(new.department)) = 'college of nursing and pharmacy' then
    new.department := coalesce(
      public.department_for_section(new.section),
      case when tg_op = 'UPDATE' then old.department end
    );
  end if;
  return new;
end $$;

drop trigger if exists registrations_resolve_legacy_department on public.registrations;
create trigger registrations_resolve_legacy_department
  before insert or update of department, section on public.registrations
  for each row execute function public._resolve_legacy_department();

drop trigger if exists profiles_resolve_legacy_department on public.profiles;
create trigger profiles_resolve_legacy_department
  before insert or update of department, section on public.profiles
  for each row execute function public._resolve_legacy_department();

-- Internal helpers: not callable through the API.
revoke all on function public.department_for_section(text) from public, anon, authenticated;
revoke all on function public._resolve_legacy_department() from public, anon, authenticated;

-- What's left for a manual fix (shown under "Messages" in the SQL Editor).
do $$
declare
  regs int;
  profs int;
begin
  select count(*) into regs from public.registrations
   where department is null or lower(btrim(department)) = 'college of nursing and pharmacy';
  select count(*) into profs from public.profiles
   where role = 'student' and (department is null or lower(btrim(department)) = 'college of nursing and pharmacy');
  raise notice 'Departments still unresolved (section matches no college): % registrations, % student profiles', regs, profs;
end $$;

-- ----------------------------------------------------------------------------
-- 20261206000017_drop_cancel_registration.sql
-- ----------------------------------------------------------------------------
-- AttendSure: registrations can't be cancelled; remove the unused cancel_registration function
-- and the cancelled_reason column only it wrote to.
-- Run after 20261206000016_backfill_legacy_department.sql. Safe to re-run.
--
-- Nothing in the app ever called it. Both signatures are dropped: the original
-- (20261017000002) and a 4-argument version that may have been applied briefly.

drop function if exists public.cancel_registration(uuid, uuid, text);
drop function if exists public.cancel_registration(uuid, uuid, text, uuid);

alter table public.registrations drop column if exists cancelled_reason;

-- ----------------------------------------------------------------------------
-- 20261206000018_export_verification_codes.sql
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 20261210000019_sections.sql
-- ----------------------------------------------------------------------------
-- AttendSure: sections managed by admins (Admin -> Sections) instead of a list in the app's code.
-- Run after 20261206000018_export_verification_codes.sql. Safe to re-run.
--
-- Each section belongs to one college and one year level. The year level is stored here, so a section's
-- name no longer has to follow the "BSN-2B" pattern. Codes are unique across colleges: a section alone
-- tells which college and year it belongs to (filters, reports and the legacy-college fix rely on this).
-- Inactive sections stay in the table so past registrations keep their college/year in filters and
-- reports, but students can no longer pick them.
-- Read and written by the server (service_role) only: RLS is on and there are no policies.

create table if not exists public.sections (
  id          uuid primary key default gen_random_uuid(),
  department  text not null check (department in ('College of Nursing', 'College of Pharmacy')),
  year_level  text not null check (year_level in ('1st Year', '2nd Year', '3rd Year', '4th Year')),
  code        text not null unique check (char_length(code) between 1 and 40 and code = upper(btrim(code))),
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

drop trigger if exists t_sections on public.sections;
create trigger t_sections before update on public.sections for each row execute function public.touch_updated_at();

alter table public.sections enable row level security;
revoke all on public.sections from anon, authenticated;

-- The sections the app offered until now.
insert into public.sections (department, year_level, code) values
  ('College of Nursing', '1st Year', 'BSN-1A'), ('College of Nursing', '1st Year', 'BSN-1B'),
  ('College of Nursing', '1st Year', 'BSN-1C'), ('College of Nursing', '1st Year', 'BSN-1D'),
  ('College of Nursing', '1st Year', 'BSN-1E'), ('College of Nursing', '1st Year', 'BSN-1F'),
  ('College of Nursing', '1st Year', 'BSN-1G'),
  ('College of Nursing', '2nd Year', 'BSN-2A'), ('College of Nursing', '2nd Year', 'BSN-2B'),
  ('College of Nursing', '2nd Year', 'BSN-2C'), ('College of Nursing', '2nd Year', 'BSN-2D'),
  ('College of Nursing', '2nd Year', 'BSN-2E'), ('College of Nursing', '2nd Year', 'BSN-2F'),
  ('College of Nursing', '3rd Year', 'BSN-3A'), ('College of Nursing', '3rd Year', 'BSN-3B'),
  ('College of Nursing', '3rd Year', 'BSN-3C'), ('College of Nursing', '3rd Year', 'BSN-3D'),
  ('College of Nursing', '4th Year', 'BSN-4A'), ('College of Nursing', '4th Year', 'BSN-4B'),
  ('College of Nursing', '4th Year', 'BSN-4C'), ('College of Nursing', '4th Year', 'BSN-4D'),
  ('College of Pharmacy', '1st Year', 'PHARMA-1A'), ('College of Pharmacy', '2nd Year', 'PHARMA-2A'),
  ('College of Pharmacy', '3rd Year', 'PHARMA-3A'), ('College of Pharmacy', '4th Year', 'PHARMA-4A')
on conflict (code) do nothing;

-- How many student profiles and registrations use each section (Admin -> Sections, and the delete check).
create or replace function public.section_usage()
returns table (code text, students bigint, registrations bigint)
language sql stable security definer set search_path = public as $$
  select s.code,
         (select count(*) from public.profiles p where p.section = s.code),
         (select count(*) from public.registrations r where r.section = s.code)
    from public.sections s
$$;

-- Rename a section and/or move it to another year level. Students and registrations that use it are
-- updated in the same transaction, so filters and reports keep matching them. Audited.
create or replace function public.admin_update_section(p_id uuid, p_code text, p_year_level text, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.sections;
  new_code text := upper(btrim(p_code));
  n_prof int := 0;
  n_reg int := 0;
begin
  select * into s from public.sections where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); end if;
  if new_code is distinct from s.code and exists (select 1 from public.sections where code = new_code) then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE');
  end if;
  if new_code = s.code and p_year_level = s.year_level then
    return jsonb_build_object('ok', true, 'students', 0, 'registrations', 0);
  end if;

  update public.sections set code = new_code, year_level = p_year_level where id = p_id;
  update public.profiles set section = new_code, year_level = p_year_level where section = s.code;
  get diagnostics n_prof = row_count;
  update public.registrations set section = new_code, year_level = p_year_level where section = s.code;
  get diagnostics n_reg = row_count;

  insert into public.attendance_audit_logs(actor_user_id, action, metadata)
  values (p_actor, 'section.updated', jsonb_build_object(
    'department', s.department,
    'before', jsonb_build_object('code', s.code, 'year_level', s.year_level),
    'after', jsonb_build_object('code', new_code, 'year_level', p_year_level),
    'students_updated', n_prof, 'registrations_updated', n_reg));
  return jsonb_build_object('ok', true, 'students', n_prof, 'registrations', n_reg);
end $$;

-- Delete a section that nobody uses. One in use is refused (IN_USE): deactivate it instead.
create or replace function public.admin_delete_section(p_id uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.sections;
  n_prof int;
  n_reg int;
begin
  select * into s from public.sections where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); end if;
  select count(*) into n_prof from public.profiles where section = s.code;
  select count(*) into n_reg from public.registrations where section = s.code;
  if n_prof > 0 or n_reg > 0 then
    return jsonb_build_object('ok', false, 'code', 'IN_USE', 'students', n_prof, 'registrations', n_reg);
  end if;

  delete from public.sections where id = p_id;
  insert into public.attendance_audit_logs(actor_user_id, action, metadata)
  values (p_actor, 'section.deleted', jsonb_build_object('department', s.department, 'year_level', s.year_level, 'code', s.code));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.section_usage() from public, anon, authenticated;
revoke all on function public.admin_update_section(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_delete_section(uuid, uuid) from public, anon, authenticated;
grant execute on function public.section_usage() to service_role;
grant execute on function public.admin_update_section(uuid, text, text, uuid) to service_role;
grant execute on function public.admin_delete_section(uuid, uuid) to service_role;

-- Make the API pick up the new columns and functions immediately.
notify pgrst, 'reload schema';

commit;
