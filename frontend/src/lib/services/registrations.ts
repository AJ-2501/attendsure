import "server-only";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/server";
import { FIELD, tdesDecrypt, tdesEncrypt } from "@/lib/crypto/tdes";
import { newAccessToken, newQrCredential, newReferenceCode, sha256Hex, studentIdDigest } from "@/lib/crypto/tokens";
import { activeSections, buildRegistrationSchema, normalizeReferenceCode, normalizeStudentId, resolveLegacyDepartment, withFixedRules, type RegistrationRules } from "@/lib/schemas";
import { getSectionCatalog } from "@/lib/services/sections";
import { serverEnv } from "@/lib/env";
import type { AttendanceRow, CredentialRow, EventRow, RegistrationRow } from "@/lib/types";

export function rulesFor(event: Pick<EventRow, "student_id_pattern" | "student_id_hint" | "required_fields">): RegistrationRules {
  return {
    ...withFixedRules(event.required_fields),
    studentIdHint: event.student_id_hint,
    emailDomain: serverEnv().schoolEmailDomain,
  };
}

export type RegisterResult =
  | { ok: true; registrationId: string; studentIdDigest: string; fullName: string; referenceCode: string; accessToken: string; eventName: string }
  | { ok: false; code: string; fields?: Record<string, string[]> };

/**
 * Registration pipeline:
 * validate -> eligibility -> HMAC lookup digest -> 3DES encrypt -> atomic RPC
 * (capacity lock, duplicate check, registration + attendance + time-in credential).
 */
export async function registerParticipant(raw: unknown, preloadedEvent?: EventRow | null): Promise<RegisterResult> {
  const db = createAdminClient();
  const eventId = typeof raw === "object" && raw && "eventId" in raw ? String((raw as { eventId: unknown }).eventId) : "";
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return { ok: false, code: "VALIDATION_ERROR", fields: { eventId: ["Select an event"] } };

  // A caller that already loaded the event (in parallel with its own checks) saves a round trip here.
  // The section list (shared cache) loads alongside the event.
  const [event, catalog] = await Promise.all([
    preloadedEvent !== undefined && (preloadedEvent === null || preloadedEvent.id === eventId)
      ? preloadedEvent
      : db.from("events").select("*").eq("id", eventId).maybeSingle<EventRow>().then((r) => r.data),
    getSectionCatalog(),
  ]);
  if (!event || event.status !== "published") return { ok: false, code: "EVENT_NOT_AVAILABLE" };

  // Students may only pick sections that are still offered; the college is resolved against every known one.
  const parsed = buildRegistrationSchema(rulesFor(event), activeSections(catalog)).safeParse(resolveLegacyDepartment(raw, catalog));
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION_ERROR", fields: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }
  const v = parsed.data;

  const digest = studentIdDigest(v.studentId);
  const access = newAccessToken();
  const cred = newQrCredential();
  const referenceCode = newReferenceCode();

  const { data, error } = await db.rpc("register_participant", {
    p_event_id: event.id,
    p_reference_code: referenceCode,
    p_access_token_hash: access.hash,
    p_name_enc: tdesEncrypt(v.fullName, FIELD.name),
    p_student_id_enc: tdesEncrypt(v.studentId, FIELD.studentId),
    p_email_enc: v.email ? tdesEncrypt(v.email, FIELD.email) : null,
    p_lookup_digest: digest,
    p_section: v.section,
    p_year_level: v.yearLevel || null,
    p_department: v.department || null,
    p_time_in_cred_id: cred.id,
    p_time_in_token_hash: cred.tokenHash,
  } as never);
  if (error) throw new Error("register_participant failed");
  const r = data as { ok: boolean; code: string; registration_id?: string };
  if (!r.ok) return { ok: false, code: r.code };
  let registrationId = r.registration_id ?? "";
  if (!registrationId) {
    const { data: row } = await db.from("registrations").select("id").eq("reference_code", referenceCode).single<{ id: string }>();
    registrationId = row?.id ?? "";
  }
  return { ok: true, registrationId, studentIdDigest: digest, fullName: v.fullName, referenceCode, accessToken: access.token, eventName: event.name };
}

export interface ParticipantView {
  registration: Pick<RegistrationRow, "id" | "reference_code" | "section" | "year_level" | "department" | "registration_status" | "registered_at">;
  fullName: string;
  maskedStudentId: string;
  event: EventRow;
  attendance: AttendanceRow;
  credentials: CredentialRow[];
}

export function maskStudentId(id: string) {
  if (id.length <= 4) return "•".repeat(id.length);
  return id.slice(0, 2) + "•".repeat(id.length - 4) + id.slice(-2);
}

/** Capability-token access for participant pages (token proves possession of the private link). */
export const getParticipantByAccessToken = cache(async (token: string): Promise<ParticipantView | null> => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const db = createAdminClient();
  const { data: reg } = await db
    .from("registrations")
    .select("*")
    .eq("access_token_hash", sha256Hex(token))
    .maybeSingle<RegistrationRow>();
  if (!reg) return null;
  const [{ data: event }, { data: attendance }, { data: credentials }] = await Promise.all([
    db.from("events").select("*").eq("id", reg.event_id).single<EventRow>(),
    db.from("attendance_records").select("*").eq("registration_id", reg.id).single<AttendanceRow>(),
    db.from("qr_credentials").select("*").eq("registration_id", reg.id).order("created_at", { ascending: true }).returns<CredentialRow[]>(),
  ]);
  if (!event || !attendance) return null;
  return {
    registration: reg,
    fullName: tdesDecrypt(reg.participant_name_encrypted, FIELD.name),
    maskedStudentId: maskStudentId(tdesDecrypt(reg.student_id_encrypted, FIELD.studentId)),
    event,
    attendance,
    credentials: credentials ?? [],
  };
});

/**
 * What the person at the door needs to confirm who is in front of them: the name and a masked student ID.
 * Never the full student ID (that stays in the audited PDF export). Callers MUST have passed requirePermission.
 */
export function scannerIdentity(reg: Pick<RegistrationRow, "participant_name_encrypted" | "student_id_encrypted">): { fullName: string; maskedStudentId: string } | null {
  try {
    return {
      fullName: tdesDecrypt(reg.participant_name_encrypted, FIELD.name),
      maskedStudentId: maskStudentId(tdesDecrypt(reg.student_id_encrypted, FIELD.studentId)),
    };
  } catch {
    return null;
  }
}

/** Staff-only decrypt helper (callers MUST have passed requirePermission). */
export function decryptIdentity(reg: Pick<RegistrationRow, "participant_name_encrypted" | "student_id_encrypted">) {
  return {
    fullName: tdesDecrypt(reg.participant_name_encrypted, FIELD.name),
    studentId: tdesDecrypt(reg.student_id_encrypted, FIELD.studentId),
  };
}

/** Staff lookup by student ID (via HMAC digest) or reference code within an event. */
export async function findRegistration(eventId: string, query: string) {
  const db = createAdminClient();
  // "SA-K7QM-2B9X", "k7qm-2b9x" and "K7QM 2B9X" all mean the same reference code.
  const q = normalizeReferenceCode(query);
  const isRef = /^SA-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(q);
  type Found = RegistrationRow & { attendance_records: Pick<AttendanceRow, "time_in_at" | "time_out_at"> | null };
  // Attendance comes embedded so callers don't need a second round trip.
  const base = db.from("registrations").select("*, attendance_records(time_in_at, time_out_at)").eq("event_id", eventId);
  const { data } = isRef
    ? await base.eq("reference_code", q).maybeSingle<Found>()
    : await base.eq("student_id_lookup_digest", studentIdDigest(normalizeStudentId(query).replace(/-/g, ""))).maybeSingle<Found>();
  return data;
}
