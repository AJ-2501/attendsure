-- AttendSure: one-off data fix for stale time-in pass expiry.
-- Run after 20261206000013_time_in_pass_at_registration.sql (Supabase Dashboard -> SQL Editor).
--
-- Before updateEvent re-synced passes on save, editing an event's time-in opening or QR validity left
-- already-issued, unused time-in passes with their old expires_at (e.g. ~600 minutes left instead of 15).
-- This re-derives them with the same rule as register_participant / issue_credential:
--   expires_at = greatest(now(), time_in_opens_at) + time_in_qr_ttl_seconds
-- Used and revoked passes are untouched. Re-running is harmless, but during an open time-in window it
-- restarts the validity of unused passes, so prefer running it once, outside an event.

update public.qr_credentials q
   set expires_at = greatest(now(), e.time_in_opens_at) + make_interval(secs => e.time_in_qr_ttl_seconds)
  from public.events e
 where q.event_id = e.id
   and q.action = 'time_in'
   and q.used_at is null
   and q.revoked_at is null;
