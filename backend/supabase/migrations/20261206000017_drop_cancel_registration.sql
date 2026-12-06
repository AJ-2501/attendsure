-- AttendSure: registrations can't be cancelled; remove the unused cancel_registration function
-- and the cancelled_reason column only it wrote to.
-- Run after 20261206000016_backfill_legacy_department.sql. Safe to re-run.
--
-- Nothing in the app ever called it. Both signatures are dropped: the original
-- (20261017000002) and a 4-argument version that may have been applied briefly.

drop function if exists public.cancel_registration(uuid, uuid, text);
drop function if exists public.cancel_registration(uuid, uuid, text, uuid);

alter table public.registrations drop column if exists cancelled_reason;
