# AttendSure — Change Summary (December 2026)

Commits on `chore/restructure-frontend-backend`:

- `e5c91e7` — Let event card clicks pass through the arrow icon
- `86d9b49` — Unify Google sign-up, harden student data, rework admin exports and filters

## Before deploying: database migrations

Run these in **Supabase → SQL Editor** (open each file, select all, copy, paste, Run).
Do **not** run the whole `APPLY_ATTENDSURE_UPDATES.sql`: its old `20261112000010` section would
rename "College of Nursing" registrations to "College of Nursing and Pharmacy".

1. `backend/supabase/migrations/20261205000012_private_student_display_name.sql`
   — stops copying Google names into `profiles.display_name` and clears existing student names.
2. `backend/supabase/migrations/20261206000013_time_in_pass_at_registration.sql`
   — issues the time-in QR at registration (valid from when time-in opens).
3. Then: `notify pgrst, 'reload schema';`

Prerequisite: migration `20261201000011_time_in_qr_ttl.sql` must already be applied.

Recommended (optional): in Supabase → Project Settings → JWT Keys, switch to **asymmetric signing keys**
so session checks run locally (see Performance below).

---

## Students

### One Google sign-in / registration flow
- `/student/login` is the single entry point (**Continue with Google**, `hd=ua.edu.ph`, `prompt=select_account`).
- `/student/signup` and signed-out `/register` redirect to it, keeping `?event=` / `next=`.
- Removed the old pre-Google form (`SignupForm.tsx`, `POST /api/student/signup`, `as_pending_signup` cookie).
- `/auth/callback`: verifies the `@ua.edu.ph` student email and Google's `email_verified`, blocks staff,
  and cleans up rejected fresh accounts. Registered students go to `/me`; new ones go to onboarding.

### Onboarding (`/student/onboarding`)
- Full name comes from the Google account (read-only); students type it only if Google has none usable.
- Student enters Student ID, College / department, Year level & section, and ticks Data Privacy consent
  (never pre-ticked). A note warns the Student ID is permanently linked.
- Registers them for the event they came for and lands on `/me` with the QR.

### Security
- Incomplete profiles can't open `/me` passes, register, claim registrations, or call `/api/register`.
- One Student ID per Google account (checked before saving + Postgres `23505`), audited as `student.registered`.
- Name and Student ID are locked on `/me` (read-only, rejected server-side if tampered).
- Onboarding is rate-limited.
- Student names are no longer stored in plaintext `profiles.display_name` (needs migration `000012`).

### College / section dropdowns
- College / department: **College of Nursing** or **College of Pharmacy**.
- "Year level & section" depends on the college: NURSING · BSN-1 … BSN-4 groups, and PHARMACY.
- Year level is derived from the section, so reports keep working. Legacy saved values must be re-picked.

### QR passes
- The time-in QR appears right after registering. Before time-in opens it shows
  "Time-in opens … · Valid for N min once time-in starts"; then a live countdown.
- Expired or missing passes are generated automatically (only while the tab is visible);
  the button is just a retry fallback.
- Time-out passes are unchanged (only after time-in, within the time-out window).

### Other
- Sign-out (student and admin) goes to the landing page.
- Landing page: hero buttons are **Student Log In** and **Admin Log In**; the top-bar login links were removed.

---

## Admin

### Participants
- Filters: Event, Search, College / department, Section, Status. Changes apply when you click
  **Apply filters**; **Clear** resets them. Filters are kept when paging.
- Search works without decrypting: a 10-digit Student ID (matched by its lookup digest) or a reference code.
- Names are never decrypted on screen: rows show the reference code plus a shortened encrypted value.
- Status filter options: Not arrived, Timed in, Completed (Cancelled removed).

### CSV export (replaces `/admin/decrypt`, which was removed)
- The export itself decrypts names and student IDs. It is POST-only, requires `records.decrypt`,
  asks for **your full name** and a **reason**, is rate-limited, and is written to the audit log
  **before** anything is decrypted (fails closed if the log can't be written).
- Exports only the registrations matching the applied filters (or the whole event when unfiltered);
  the file name says what's inside, e.g. `attendance-nursing-week-2026-bsn-2b-completed-2026-12-06.csv`.
- A searched Student ID is logged as `[student ID]`, never the number itself.
- Protected against spreadsheet formula injection; UTF-8 BOM so names with ñ/é open correctly in Excel.
- Columns: reference_code, name, student_id, section, year_level, department, registration_status,
  time_in_at, time_out_at, attendance_status, registered_at (time-in/out ref columns removed).

### Event form
- Removed "Event starts / ends": derived as time-in opens → time-out closes (or time-in closes).
- Removed the Time in / Time out / Require time out checkboxes (always on).
- Removed the "Registration form" section (standard rules applied automatically) and the time-out hints.

### Wording
- "Checked in" is now "Timed in" everywhere it is shown (the stored status value `checked_in` is unchanged).

---

## Performance and fixes
- Session checks use `getClaims()` instead of `getUser()` (local JWT check with asymmetric keys);
  `/auth/callback` skips the proxy's session check.
- Creating an event redirects from the server action (one round trip); drafts don't refresh public pages.
- Preconnect to Supabase and Google to speed up "Continue with Google".
- Fixed a hydration error on the scanner's Online/Offline indicator.
- Event cards: tapping the arrow icon opens the event (`e5c91e7`).

## Verification
`npm test` (216 tests), `npm run lint` and `npm run build` pass in `frontend/`.
Changes were not tested end-to-end in a browser or against the live database.
