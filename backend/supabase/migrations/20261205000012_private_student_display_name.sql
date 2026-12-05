-- AttendSure: keep student names out of plaintext columns.
-- Run after 20261201000011_time_in_qr_ttl.sql. Safe to re-run.
--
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
