import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/server";
import { sessionProfileRow, type SessionProfile } from "@/lib/auth/session";
import { FIELD, tdesDecrypt, tdesEncrypt } from "@/lib/crypto/tdes";
import { deriveQrToken, newAccessToken, studentIdDigest } from "@/lib/crypto/tokens";
import { activeSections, buildStudentProfileUpdateSchema, normalizeName, normalizeStudentId, resolveLegacyDepartment, studentIdField, type StudentDetails } from "@/lib/schemas";
import { getSectionCatalog } from "@/lib/services/sections";
import { registerParticipant } from "@/lib/services/registrations";
import { listPublishedEvents } from "@/lib/services/events";
import { effectiveStatus, registrationPhase, timeOutWindow } from "@/lib/time";
import { selfIssueCredential } from "@/lib/services/credentials";
import { log } from "@/lib/logger";
import type { AttendanceRow, CredentialRow, EventRow, RegistrationRow } from "@/lib/types";

/*
 * Ownership model: an account sees ONLY registrations linked to it (registrations.linked_profile_id).
 * A link is made when the signed-in student registers, or when they prove a registration with its
 * own reference code. Matching on student ID alone would expose another student's passes to anyone
 * who registers with that ID.
 */

// ---------------------------------------------------------------------------
// Accounts (created by Google sign-in only; see /auth/callback)
// ---------------------------------------------------------------------------

/** Attach a registration to an account and remember the account's student ID. */
export async function linkRegistration(profileId: string, registrationId: string, digest: string) {
  const db = createAdminClient();
  await Promise.all([
    db.from("registrations").update({ linked_profile_id: profileId }).eq("id", registrationId),
    db.from("profiles").update({ student_id_digest: digest }).eq("id", profileId).is("student_id_digest", null),
  ]);
}

/** The student ID digest an account is tied to, if any. */
export async function getProfileDigest(profileId: string): Promise<string | null> {
  const { data } = await createAdminClient().from("profiles").select("student_id_digest").eq("id", profileId).maybeSingle<{ student_id_digest: string | null }>();
  return data?.student_id_digest ?? null;
}

async function findProvenRegistration(studentId: string, referenceCode: string) {
  const digest = studentIdDigest(normalizeStudentId(studentId));
  const { data } = await createAdminClient()
    .from("registrations")
    .select("id, participant_name_encrypted, linked_profile_id")
    .eq("reference_code", referenceCode.trim().toUpperCase())
    .eq("student_id_lookup_digest", digest)
    .maybeSingle<Pick<RegistrationRow, "id" | "participant_name_encrypted"> & { linked_profile_id: string | null }>();
  return data ? { ...data, digest } : null;
}

export type ClaimResult = { ok: true } | { ok: false; code: "INVALID_PROOF" | "ALREADY_CLAIMED" | "OTHER_STUDENT" };

/** Signed-in student adds an older registration to their dashboard. */
export async function claimRegistration(profileId: string, studentId: string, referenceCode: string): Promise<ClaimResult> {
  const [reg, digest] = await Promise.all([findProvenRegistration(studentId, referenceCode), getProfileDigest(profileId)]);
  if (!reg) return { ok: false, code: "INVALID_PROOF" };
  if (reg.linked_profile_id === profileId) return { ok: true };
  if (reg.linked_profile_id) return { ok: false, code: "ALREADY_CLAIMED" };
  if (digest && digest !== reg.digest) return { ok: false, code: "OTHER_STUDENT" };
  await linkRegistration(profileId, reg.id, reg.digest);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export interface StudentEventRecord {
  registrationId: string;
  referenceCode: string;
  registrationStatus: RegistrationRow["registration_status"];
  section: string;
  event: Pick<EventRow, "id" | "name" | "venue" | "timezone" | "starts_at" | "ends_at" | "allow_time_in" | "allow_time_out" | "require_time_out" | "time_in_opens_at" | "time_in_closes_at" | "time_out_opens_at" | "time_out_closes_at" | "time_in_qr_ttl_seconds" | "time_out_qr_ttl_seconds">;
  attendance: Pick<AttendanceRow, "time_in_at" | "time_out_at" | "time_in_ref" | "time_out_ref" | "status"> | null;
  /** QR payloads — only ever sent to the signed-in owner. */
  timeIn: { token: string; expiresAt: string } | null;
  timeOut: { token: string; expiresAt: string } | null;
  timeOutWindow: { opens: string; closes: string };
}

export interface StudentDashboard {
  fullName: string | null;
  maskedStudentId: string | null;
  records: StudentEventRecord[];
}

function mask(id: string) {
  return id.length <= 4 ? "•".repeat(id.length) : id.slice(0, 4) + "•".repeat(Math.max(0, id.length - 6)) + id.slice(-2);
}

type CredJoin = Pick<CredentialRow, "id" | "action" | "expires_at" | "created_at" | "used_at" | "revoked_at">;
type RegJoin = Pick<RegistrationRow, "id" | "reference_code" | "registration_status" | "section" | "participant_name_encrypted" | "student_id_encrypted" | "registered_at"> & {
  events: StudentEventRecord["event"] | null;
  attendance_records: StudentEventRecord["attendance"] | StudentEventRecord["attendance"][] | null;
  qr_credentials: CredJoin[] | null;
};

export async function getStudentDashboard(profileId: string): Promise<StudentDashboard> {
  const db = createAdminClient();
  const { data } = await db
    .from("registrations")
    .select(
      "id, reference_code, registration_status, section, participant_name_encrypted, student_id_encrypted, registered_at, " +
        "events(id, name, venue, timezone, starts_at, ends_at, allow_time_in, allow_time_out, require_time_out, time_in_opens_at, time_in_closes_at, time_out_opens_at, time_out_closes_at, time_in_qr_ttl_seconds, time_out_qr_ttl_seconds), " +
        "attendance_records(time_in_at, time_out_at, time_in_ref, time_out_ref, status), " +
        // Credentials embedded in the same request (one round trip instead of two).
        "qr_credentials(id, action, expires_at, created_at, used_at, revoked_at)",
    )
    .eq("linked_profile_id", profileId)
    .returns<RegJoin[]>();
  const rows = (data ?? []).filter((r) => r.events);
  const now = Date.now();

  let fullName: string | null = null;
  let maskedStudentId: string | null = null;
  const latest = [...rows].sort((a, b) => b.registered_at.localeCompare(a.registered_at))[0];
  if (latest) {
    try {
      fullName = tdesDecrypt(latest.participant_name_encrypted, FIELD.name);
      maskedStudentId = mask(tdesDecrypt(latest.student_id_encrypted, FIELD.studentId));
    } catch {}
  }

  const records = rows
    .map<StudentEventRecord>((r) => {
      const ev = r.events!;
      const att = Array.isArray(r.attendance_records) ? (r.attendance_records[0] ?? null) : r.attendance_records;
      const active = r.registration_status === "registered" && now < Date.parse(ev.ends_at) + 2 * 3600_000;
      const mine = (r.qr_credentials ?? [])
        .filter((c) => !c.used_at && !c.revoked_at)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const live = (c: CredJoin) => c.expires_at !== null && Date.parse(c.expires_at) > now;
      const tin = mine.find((c) => c.action === "time_in" && live(c));
      const tout = mine.find((c) => c.action === "time_out" && live(c));
      return {
        registrationId: r.id,
        referenceCode: r.reference_code,
        registrationStatus: r.registration_status,
        section: r.section,
        event: ev,
        attendance: att,
        timeIn: active && ev.allow_time_in && !att?.time_in_at && tin ? { token: deriveQrToken(tin.id), expiresAt: tin.expires_at! } : null,
        timeOut: active && att?.time_in_at && !att.time_out_at && tout ? { token: deriveQrToken(tout.id), expiresAt: tout.expires_at! } : null,
        timeOutWindow: timeOutWindow(ev),
      };
    })
    .sort((a, b) => b.event.starts_at.localeCompare(a.event.starts_at));
  return { fullName, maskedStudentId, records };
}

async function ownsRegistration(profileId: string, registrationId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(registrationId)) return false;
  const { data } = await createAdminClient()
    .from("registrations")
    .select("id")
    .eq("id", registrationId)
    .eq("linked_profile_id", profileId)
    .maybeSingle();
  return Boolean(data);
}

/** Student requests a short-lived time-in or time-out QR for one of their own registrations. */
export async function issueAttendancePass(profileId: string, registrationId: string, action: "time_in" | "time_out") {
  if (!(await ownsRegistration(profileId, registrationId))) return { ok: false as const, code: "NOT_REGISTERED" };
  return selfIssueCredential(registrationId, action);
}

/**
 * Issue a fresh private pass link for one of the student's own registrations.
 * Only a hash of the link token is stored, so the old link stops working (single active link).
 */
export async function reissuePassLink(profileId: string, registrationId: string): Promise<string | null> {
  if (!(await ownsRegistration(profileId, registrationId))) return null;
  const access = newAccessToken();
  const { data } = await createAdminClient()
    .from("registrations")
    .update({ access_token_hash: access.hash })
    .eq("id", registrationId)
    .eq("registration_status", "registered")
    .select("id")
    .maybeSingle();
  return data ? access.token : null;
}

/** Details to prefill a registration form: saved profile first, else the latest registration. */
export async function getStudentPrefill(profileId: string) {
  // Both lookups in parallel: the fallback costs one cheap indexed read but saves a round trip.
  const [saved, { data }] = await Promise.all([
    getStudentProfile(profileId),
    createAdminClient()
      .from("registrations")
      .select("participant_name_encrypted, student_id_encrypted, section, year_level, department, email_encrypted, registered_at")
      .eq("linked_profile_id", profileId)
      .order("registered_at", { ascending: false })
      .limit(1)
      .maybeSingle<Pick<RegistrationRow, "participant_name_encrypted" | "student_id_encrypted" | "section" | "year_level" | "department" | "email_encrypted">>(),
  ]);
  if (saved) return saved;
  if (!data) return null;
  try {
    return {
      fullName: tdesDecrypt(data.participant_name_encrypted, FIELD.name),
      studentId: tdesDecrypt(data.student_id_encrypted, FIELD.studentId),
      section: data.section,
      yearLevel: data.year_level ?? "",
      department: data.department ?? "",
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Event-independent student profiles
// ---------------------------------------------------------------------------

export interface StudentProfile {
  fullName: string;
  studentId: string;
  section: string;
  yearLevel: string;
  department: string;
}

export type SaveDetailsResult = { ok: true } | { ok: false; code: "STUDENT_ID_TAKEN" | "SAVE_FAILED" };

/** Postgres unique_violation: another profile already holds this student ID digest. */
const UNIQUE_VIOLATION = "23505";

/** Save a student's details on their profile (encrypted). */
export async function saveStudentDetails(profileId: string, v: Omit<StudentDetails, "consent">): Promise<SaveDetailsResult> {
  const { error } = await createAdminClient()
    .from("profiles")
    .update({
      full_name_encrypted: tdesEncrypt(v.fullName, FIELD.profileName),
      student_id_encrypted: tdesEncrypt(v.studentId, FIELD.profileStudentId),
      student_id_digest: studentIdDigest(v.studentId),
      section: v.section,
      year_level: v.yearLevel,
      department: v.department,
    })
    .eq("id", profileId);
  if (!error) return { ok: true };
  if (error.code === UNIQUE_VIOLATION) return { ok: false, code: "STUDENT_ID_TAKEN" };
  log.error("student_profile_save", { message: error.message });
  return { ok: false, code: "SAVE_FAILED" };
}

/** True if a different account already holds this student ID (indexed: profiles_student_id_digest_idx). */
export async function isStudentIdTaken(digest: string, exceptProfileId: string): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from("profiles")
    .select("id")
    .eq("student_id_digest", digest)
    .neq("id", exceptProfileId)
    .limit(1);
  // Fail closed: if we can't check, don't bind the ID.
  if (error) throw new Error(`student id lookup failed: ${error.message}`);
  return (data ?? []).length > 0;
}

export const STUDENT_ID_TAKEN_MESSAGE =
  "This Student ID is already linked to another Google account. If it's yours, contact the event organizer.";

export type CompleteRegistrationResult<T = undefined> = { ok: true; afterSave?: T } | { ok: false; fields: Record<string, string[]> };

/**
 * Onboarding, once per account: bind a student ID to this Google account (1-to-1, permanent), save the
 * encrypted details, and record it in the audit log. An account that already has a student ID digest
 * (e.g. from a claimed registration) must use that same ID.
 */
export async function completeStudentRegistration<T = undefined>(
  profileId: string,
  details: Omit<StudentDetails, "consent">,
  /** `currentDigest`: the account's student ID digest from the session's profile row; read here when omitted. */
  meta: { nameSource: "google" | "manual"; currentDigest?: string | null },
  /** Work that needs the saved details (registering for an event); runs alongside the audit write. */
  afterSave?: () => Promise<T>,
): Promise<CompleteRegistrationResult<T>> {
  const db = createAdminClient();
  const digest = studentIdDigest(details.studentId);
  const [current, taken] = await Promise.all([
    meta.currentDigest !== undefined
      ? { student_id_digest: meta.currentDigest }
      : db.from("profiles").select("student_id_digest").eq("id", profileId).maybeSingle<{ student_id_digest: string | null }>().then((r) => (r.error ? null : r.data)),
    isStudentIdTaken(digest, profileId),
  ]);
  if (!current) return { ok: false, fields: { form: ["Couldn't load your account. Please sign in again."] } };
  if (current.student_id_digest && current.student_id_digest !== digest) {
    return { ok: false, fields: { studentId: ["This account is already linked to a different Student ID. Use the ID from your earlier registration."] } };
  }
  if (taken) return { ok: false, fields: { studentId: [STUDENT_ID_TAKEN_MESSAGE] } };

  const saved = await saveStudentDetails(profileId, details);
  if (!saved.ok) {
    return saved.code === "STUDENT_ID_TAKEN"
      ? { ok: false, fields: { studentId: [STUDENT_ID_TAKEN_MESSAGE] } }
      : { ok: false, fields: { form: ["Couldn't save your details. Please try again."] } };
  }

  // Never store the student ID itself in the log; the profile row holds the (encrypted) binding.
  const [{ error: auditError }, after] = await Promise.all([
    db.from("attendance_audit_logs").insert({
      actor_user_id: profileId,
      action: "student.registered",
      metadata: { name_source: meta.nameSource, had_digest: Boolean(current.student_id_digest) },
    }),
    afterSave?.(),
  ]);
  if (auditError) log.error("student_registered_audit_failed", { message: auditError.message });
  return { ok: true, afterSave: after };
}

type ProfileRow = { full_name_encrypted: string | null; student_id_encrypted: string | null; section: string | null; year_level: string | null; department: string | null };

function decodeStudentProfile(data: ProfileRow | null): StudentProfile | null {
  if (!data?.full_name_encrypted || !data.student_id_encrypted) return null;
  try {
    return {
      fullName: tdesDecrypt(data.full_name_encrypted, FIELD.profileName),
      studentId: tdesDecrypt(data.student_id_encrypted, FIELD.profileStudentId),
      section: data.section ?? "",
      yearLevel: data.year_level ?? "",
      department: data.department ?? "",
    };
  } catch {
    return null;
  }
}

/** Saved student details (decrypted server-side); null if the student has no saved profile yet. */
export const getStudentProfile = cache(async (profileId: string): Promise<StudentProfile | null> => {
  const { data, error } = await createAdminClient()
    .from("profiles")
    .select("full_name_encrypted, student_id_encrypted, section, year_level, department")
    .eq("id", profileId)
    .maybeSingle<ProfileRow>();
  return error ? null : decodeStudentProfile(data);
});

/**
 * The signed-in student's own saved details, decoded from the profile row the session check already
 * read (no second profiles query). Falls back to a query when that row isn't available.
 */
export async function getOwnStudentProfile(session: SessionProfile): Promise<StudentProfile | null> {
  const row = sessionProfileRow(session);
  return row ? decodeStudentProfile(row) : getStudentProfile(session.profileId);
}

export type QuickRegisterResult =
  | { ok: true; referenceCode: string }
  | { ok: false; message: string; needsProfile?: boolean };

const QUICK_ERRORS: Record<string, string> = {
  DUPLICATE_REGISTRATION: "You're already registered for this event.",
  EVENT_NOT_AVAILABLE: "This event isn't accepting registrations.",
  REGISTRATION_CLOSED: "Registration for this event is closed.",
  EVENT_FULL: "This event is full.",
};

const FIELD_LABEL: Record<string, string> = {
  studentId: "Student ID", email: "Email", department: "College / department", yearLevel: "Year level & section", section: "Year level & section", fullName: "Name",
};

/**
 * One-tap registration using the student's saved profile; links the registration to the account.
 * `preloaded` passes the profile and event when the caller already has them (loaded in parallel with its
 * own checks), so this costs only the registration RPC and the link.
 */
export async function registerFromProfile(
  profileId: string,
  accountEmail: string | null,
  eventId: string,
  preloaded: { profile?: StudentProfile | null; event?: EventRow | null } = {},
): Promise<QuickRegisterResult> {
  const profile = preloaded.profile !== undefined ? preloaded.profile : await getStudentProfile(profileId);
  if (!profile) return { ok: false, needsProfile: true, message: "Add your student details first." };
  const result = await registerParticipant({
    eventId,
    fullName: profile.fullName,
    studentId: profile.studentId,
    // The year level is derived from the section by registerParticipant's schema.
    section: profile.section,
    department: profile.department,
    email: accountEmail ?? "",
    consent: true,
  }, preloaded.event);
  if (!result.ok) {
    if (result.code === "VALIDATION_ERROR") {
      const first = Object.entries(result.fields ?? {})[0];
      return {
        ok: false,
        needsProfile: true,
        message: first
          ? `${FIELD_LABEL[first[0]] ?? first[0]}: ${first[1][0]}. Update your details and try again.`
          : "Your details don't meet this event's requirements.",
      };
    }
    return { ok: false, message: QUICK_ERRORS[result.code] ?? "Couldn't register. Please try again." };
  }
  // register_participant already issued the time-in pass (valid from time-in opening), so /me shows it right away.
  if (result.registrationId) await linkRegistration(profileId, result.registrationId, result.studentIdDigest);
  return { ok: true, referenceCode: result.referenceCode };
}

const LOCKED_ID = "Your Student ID is permanently linked to your account and can't be changed.";
const LOCKED_NAME = "Your name comes from your Google account and can't be changed here.";

/** Update saved details. Section, year level and department only: name and student ID are locked. */
export async function updateStudentProfile(profileId: string, raw: unknown): Promise<{ ok: true } | { ok: false; fields: Record<string, string[]> }> {
  const [catalog, current] = await Promise.all([getSectionCatalog(), getStudentProfile(profileId)]);
  const input = resolveLegacyDepartment((raw ?? {}) as Record<string, unknown>, catalog);
  const parsed = buildStudentProfileUpdateSchema(activeSections(catalog)).safeParse(input);
  if (!current) return { ok: false, fields: { form: ["Finish your registration first."] } };

  // Reject tampered requests that try to change a locked field (blank or unchanged values are fine).
  const fields: Record<string, string[]> = parsed.success ? {} : (parsed.error.flatten().fieldErrors as Record<string, string[]>);
  if (typeof input.studentId === "string" && input.studentId.trim()) {
    const id = studentIdField.safeParse(input.studentId);
    if (!id.success || id.data !== current.studentId) fields.studentId = [LOCKED_ID];
  }
  if (typeof input.fullName === "string" && input.fullName.trim() && normalizeName(input.fullName) !== current.fullName) {
    fields.fullName = [LOCKED_NAME];
  }
  if (!parsed.success || Object.keys(fields).length) return { ok: false, fields };

  const { error } = await createAdminClient()
    .from("profiles")
    .update({ section: parsed.data.section, year_level: parsed.data.yearLevel, department: parsed.data.department })
    .eq("id", profileId);
  if (error) {
    log.error("student_profile_update", { message: error.message });
    return { ok: false, fields: { form: ["Couldn't save your details. Please try again."] } };
  }
  return { ok: true };
}

/** Published events open for registration that this student hasn't joined yet. */
export async function listOpenEventsForStudent(profileId: string) {
  const now = new Date();
  const [published, { data }] = await Promise.all([
    listPublishedEvents(),
    createAdminClient()
      .from("registrations")
      .select("event_id")
      .eq("linked_profile_id", profileId)
      .returns<{ event_id: string }[]>(),
  ]);
  const events = published.filter((e) => registrationPhase(e, now) === "open" && effectiveStatus(e, now) !== "completed");
  if (!events.length) return [];
  const joined = new Set((data ?? []).map((r) => r.event_id));
  return events
    .filter((e) => !joined.has(e.id))
    .map((e) => ({ id: e.id, name: e.name, venue: e.venue, timezone: e.timezone, starts_at: e.starts_at, ends_at: e.ends_at, capacity: e.capacity }));
}
