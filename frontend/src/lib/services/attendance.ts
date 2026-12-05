import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";
import { hashScannedToken } from "@/lib/crypto/tokens";
import { FIELD, tdesDecrypt, type FieldKey } from "@/lib/crypto/tdes";
import { getEventById } from "@/lib/services/events";
import { formatCsvDateTime } from "@/lib/time";
import type { ParticipantFilterValues } from "@/lib/participant-filters";
import { applyParticipantFilters, attendanceEmbed } from "@/lib/services/participant-query";
import type { AttendanceRow, EventStats, RegistrationRow } from "@/lib/types";

const NO_FILTERS: ParticipantFilterValues = { q: "", department: "", section: "", status: "" };
/** CSV rows end in CRLF (RFC 4180), which spreadsheet apps expect. */
const CRLF = "\r\n";

type ExportAttendance = Pick<AttendanceRow, "time_in_at" | "time_out_at" | "status">;
type ExportRow = Pick<
  RegistrationRow,
  "id" | "reference_code" | "participant_name_encrypted" | "student_id_encrypted" | "section" | "year_level" | "department" | "registration_status" | "registered_at"
> & { attendance_records: ExportAttendance | ExportAttendance[] | null };

export type ScanResult = {
  code: string;
  registrationId: string | null;
  recordedAt: string | null;
  confirmationRef: string | null;
  replayed: boolean;
};

export async function processScan(
  rawToken: string,
  eventId: string,
  action: "time_in" | "time_out",
  actorProfileId: string,
  idempotencyKey?: string,
): Promise<ScanResult> {
  const tokenHash = hashScannedToken(rawToken);
  if (!tokenHash) return { code: "INVALID_TOKEN", registrationId: null, recordedAt: null, confirmationRef: null, replayed: false };
  const db = createAdminClient();
  const { data, error } = await db.rpc("process_scan", {
    p_token_hash: tokenHash,
    p_event_id: eventId,
    p_action: action,
    p_actor: actorProfileId,
    p_idempotency_key: idempotencyKey ?? null,
  } as never);
  if (error) throw error;
  const r = data as { code: string; registration_id?: string; recorded_at?: string; confirmation_ref?: string; replayed?: boolean };
  return {
    code: r.code,
    registrationId: r.registration_id ?? null,
    recordedAt: r.recorded_at ?? null,
    confirmationRef: r.confirmation_ref ?? null,
    replayed: r.replayed ?? false,
  };
}

/** Peek at a scanned credential (no side effects): which action and event it was issued for. */
export async function describeCredential(rawToken: string): Promise<{ action: "time_in" | "time_out"; eventId: string; eventName: string | null } | null> {
  const tokenHash = hashScannedToken(rawToken);
  if (!tokenHash) return null;
  const { data } = await createAdminClient()
    .from("qr_credentials")
    .select("action, event_id, events(name)")
    .eq("token_hash", tokenHash)
    .maybeSingle<{ action: "time_in" | "time_out"; event_id: string; events: { name: string } | null }>();
  return data ? { action: data.action, eventId: data.event_id, eventName: data.events?.name ?? null } : null;
}

export async function manualAttendance(
  registrationId: string,
  eventId: string,
  action: "time_in" | "time_out",
  actorProfileId: string,
  reason: string,
): Promise<ScanResult> {
  const db = createAdminClient();
  const { data, error } = await db.rpc("manual_attendance", {
    p_registration_id: registrationId,
    p_event_id: eventId,
    p_action: action,
    p_actor: actorProfileId,
    p_reason: reason,
    p_idempotency_key: randomUUID(),
  } as never);
  if (error) throw error;
  const r = data as { code: string; registration_id?: string; recorded_at?: string; confirmation_ref?: string; replayed?: boolean };
  return {
    code: r.code,
    registrationId: r.registration_id ?? null,
    recordedAt: r.recorded_at ?? null,
    confirmationRef: r.confirmation_ref ?? null,
    replayed: r.replayed ?? false,
  };
}

export async function correctAttendance(
  registrationId: string,
  timeIn: string | null,
  timeOut: string | null,
  actor: string,
  reason: string,
) {
  const db = createAdminClient();
  const { data, error } = await db.rpc("correct_attendance", {
    p_registration_id: registrationId,
    p_time_in: timeIn,
    p_time_out: timeOut,
    p_actor: actor,
    p_reason: reason,
  } as never);
  if (error) throw error;
  return data as { ok: boolean; code: string };
}

export async function getEventStats(eventId: string): Promise<EventStats | null> {
  const db = createAdminClient();
  const { data, error } = await db.rpc("event_stats", { p_event_id: eventId } as never);
  if (error) return null;
  return data as EventStats;
}

export async function getSectionBreakdown(eventId: string, dimension: "section" | "year_level" | "department") {
  const db = createAdminClient();
  const { data } = await db.rpc("section_breakdown", { p_event_id: eventId, p_dimension: dimension } as never);
  return (data ?? []) as { label: string; registered: number; timed_in: number; timed_out: number }[];
}

export async function getAuditLog(eventId: string, page = 1, pageSize = 25) {
  const db = createAdminClient();
  const from = (page - 1) * pageSize;
  const { data, count } = await db
    .from("attendance_audit_logs")
    .select("*", { count: "exact" })
    .eq("event_id", eventId)
    .order("created_at", { ascending: false })
    .range(from, from + pageSize - 1);
  return { rows: data ?? [], total: count ?? 0 };
}

/**
 * One CSV cell, quoted. Values starting with = + - @ tab or CR get a leading ' so spreadsheet apps show
 * them as text instead of running them as formulas (CSV injection), e.g. a name like "=HYPERLINK(...)".
 */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Decrypt one field for the export; a damaged value becomes a marker instead of failing the whole file. */
function decryptCell(envelope: string, field: (typeof FIELD)[FieldKey]): string {
  try {
    return tdesDecrypt(envelope, field);
  } catch {
    return "(unreadable)";
  }
}

export const CSV_HEADER =
  "reference_code,name,student_id,section,year_level,department,registration_status,time_in_at,time_out_at,attendance_status,registered_at";

/**
 * Attendance export with names and student IDs DECRYPTED. Call it only after the request is authorized
 * (`records.decrypt`) and the export is recorded in the audit log (see /api/reports/export).
 */
export async function exportAttendanceCsv(
  eventId: string,
  filters: ParticipantFilterValues = NO_FILTERS,
): Promise<{ csv: string; rowCount: number }> {
  const db = createAdminClient();
  // Same filter rules as the Participants list (participant-query.ts): the file holds exactly the rows on screen.
  const query = db
    .from("registrations")
    .select(
      "id, reference_code, participant_name_encrypted, student_id_encrypted, section, year_level, department, registration_status, registered_at, " +
        `${attendanceEmbed(filters)}(time_in_at, time_out_at, status)`,
    )
    .eq("event_id", eventId);
  const [{ data, error }, event] = await Promise.all([
    applyParticipantFilters(query, filters).order("registered_at").returns<ExportRow[]>(),
    getEventById(eventId),
  ]);
  // Never hand out a silently empty file when the read failed.
  if (error) throw error;
  const list = data ?? [];
  const tz = event?.timezone ?? "Asia/Manila";
  const fmt = (iso: string | null | undefined) => formatCsvDateTime(iso, tz);
  const rows = list.map((r) => {
    const att = Array.isArray(r.attendance_records) ? r.attendance_records[0] : r.attendance_records;
    return [
      r.reference_code, decryptCell(r.participant_name_encrypted, FIELD.name), decryptCell(r.student_id_encrypted, FIELD.studentId),
      r.section, r.year_level ?? "", r.department ?? "",
      r.registration_status, fmt(att?.time_in_at), fmt(att?.time_out_at), att?.status ?? "", fmt(r.registered_at),
    ].map(csvCell).join(",");
  });
  // The BOM makes Excel open the file as UTF-8 (names with ñ, é, …).
  return { csv: "\uFEFF" + [CSV_HEADER, ...rows].join(CRLF), rowCount: list.length };
}
