-- AttendSure: students get their time-in QR as soon as they register.
-- Run after 20261205000012_private_student_display_name.sql. Safe to re-run.
--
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
