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

notify pgrst, 'reload schema';
