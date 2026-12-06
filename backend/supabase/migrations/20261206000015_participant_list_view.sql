-- AttendSure: order the admin Participants list by attendance progress across all pages.
-- Run after 20261206000013_time_in_pass_at_registration.sql. Safe to re-run.
--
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

-- Make the API see the new view immediately.
notify pgrst, 'reload schema';
