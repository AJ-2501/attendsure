-- AttendSure: backfill the retired "College of Nursing and Pharmacy" (and missing) departments.
-- Run after 20261206000015_participant_list_view.sql. Safe to re-run.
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
