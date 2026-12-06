import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/server";
import { hashScannedToken } from "@/lib/crypto/tokens";
import { FIELD, tdesDecrypt, type FieldKey } from "@/lib/crypto/tdes";
import { getEventById } from "@/lib/services/events";
import { formatExportDateTime, formatInZone, formatTimeRange } from "@/lib/time";
import { describeFilters, NO_PARTICIPANT_FILTERS, type ParticipantFilterValues } from "@/lib/participant-filters";
import { DEPARTMENTS, SECTION_GROUPS_BY_DEPARTMENT, YEAR_LEVELS } from "@/lib/schemas";
import { applyParticipantFilters, attendanceEmbed } from "@/lib/services/participant-query";
import type { AttendanceRow, EventStats, RegistrationRow } from "@/lib/types";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";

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

/** The pass holder's encrypted identity, as describeCredential returns it (decrypt only after authorization). */
export type CredentialHolder = Pick<RegistrationRow, "event_id" | "participant_name_encrypted" | "student_id_encrypted">;

/**
 * Peek at a scanned credential (no side effects): which action and event it was issued for, plus its
 * holder's encrypted identity, all in one read so the scan route needs no extra round trip afterwards.
 */
export async function describeCredential(rawToken: string): Promise<{
  action: "time_in" | "time_out";
  eventId: string;
  eventName: string | null;
  registrationId: string;
  holder: CredentialHolder | null;
} | null> {
  const tokenHash = hashScannedToken(rawToken);
  if (!tokenHash) return null;
  const { data } = await createAdminClient()
    .from("qr_credentials")
    .select("action, event_id, registration_id, events(name), registrations(event_id, participant_name_encrypted, student_id_encrypted)")
    .eq("token_hash", tokenHash)
    .maybeSingle<{
      action: "time_in" | "time_out";
      event_id: string;
      registration_id: string;
      events: { name: string } | null;
      registrations: CredentialHolder | null;
    }>();
  return data
    ? { action: data.action, eventId: data.event_id, eventName: data.events?.name ?? null, registrationId: data.registration_id, holder: data.registrations }
    : null;
}

export async function manualAttendance(
  registrationId: string,
  eventId: string,
  action: "time_in" | "time_out",
  actorProfileId: string,
  reason: string,
  /** From the client, so a double-submitted or retried entry is recorded once (the database replays it). */
  idempotencyKey?: string,
): Promise<ScanResult> {
  const db = createAdminClient();
  const { data, error } = await db.rpc("manual_attendance", {
    p_registration_id: registrationId,
    p_event_id: eventId,
    p_action: action,
    p_actor: actorProfileId,
    p_reason: reason,
    p_idempotency_key: idempotencyKey ?? randomUUID(),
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

export type BreakdownRow = { label: string; registered: number; timed_in: number; timed_out: number };
export type ReportFilterValues = Pick<ParticipantFilterValues, "department" | "yearLevel" | "section">;
type ReportRow = { department: string | null; year_level: string | null; section: string | null; time_in_at: string | null; time_out_at: string | null };

/** PostgREST returns at most this many rows per request (Supabase's default max-rows). */
const REPORT_PAGE = 1000;
const NO_GROUP = "(none)";
// Groups in the order the forms list them; anything else (legacy values, "(none)") after, alphabetically.
const SECTION_ORDER = DEPARTMENTS.flatMap((d) => SECTION_GROUPS_BY_DEPARTMENT[d].flatMap((g) => g.sections));
const KNOWN_ORDER: Record<"department" | "year_level" | "section", readonly string[]> = { department: DEPARTMENTS, year_level: YEAR_LEVELS, section: SECTION_ORDER };

function breakdown(rows: ReportRow[], key: keyof typeof KNOWN_ORDER): BreakdownRow[] {
  const groups = new Map<string, BreakdownRow>();
  for (const r of rows) {
    const label = r[key]?.trim() || NO_GROUP;
    const g = groups.get(label) ?? { label, registered: 0, timed_in: 0, timed_out: 0 };
    g.registered++;
    if (r.time_in_at) g.timed_in++;
    if (r.time_out_at) g.timed_out++;
    groups.set(label, g);
  }
  const rank = (label: string) => {
    const i = KNOWN_ORDER[key].indexOf(label);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...groups.values()].sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label));
}

/**
 * Reports for one event, narrowed by college / year level / section: totals plus the per-college,
 * per-section and per-year breakdowns, all from the same rows so the numbers always agree. Reads only
 * non-PII columns of participant_list_view (nothing is decrypted). Cancelled registrations don't count;
 * `matching` also includes them, so it equals the number of rows a PDF export of these filters holds.
 */
export async function getFilteredEventReport(eventId: string, filters: Partial<ReportFilterValues> = {}) {
  const db = createAdminClient();
  // Exact matches only (event_id + the chosen college / year level / section).
  const matches: [string, string][] = [["event_id", eventId]];
  if (filters.department) matches.push(["department", filters.department]);
  if (filters.yearLevel) matches.push(["year_level", filters.yearLevel]);
  if (filters.section) matches.push(["section", filters.section]);

  // Every non-cancelled row, page by page (a large event exceeds one response), plus the export's row count.
  async function allRows(): Promise<ReportRow[]> {
    const rows: ReportRow[] = [];
    for (let from = 0; ; from += REPORT_PAGE) {
      let q = db.from("participant_list_view").select("department, year_level, section, time_in_at, time_out_at");
      for (const [column, value] of matches) q = q.eq(column, value);
      const { data, error } = await q
        .neq("registration_status", "cancelled")
        .order("id")
        .range(from, from + REPORT_PAGE - 1)
        .returns<ReportRow[]>();
      if (error) throw error;
      rows.push(...(data ?? []));
      if (!data || data.length < REPORT_PAGE) return rows;
    }
  }
  let countQuery = db.from("participant_list_view").select("id", { count: "exact", head: true });
  for (const [column, value] of matches) countQuery = countQuery.eq(column, value);
  const [rows, { count, error }] = await Promise.all([allRows(), countQuery]);
  if (error) throw error;

  return {
    stats: {
      registered: rows.length,
      timed_in: rows.filter((r) => r.time_in_at).length,
      timed_out: rows.filter((r) => r.time_out_at).length,
    },
    matching: count ?? rows.length,
    departmentData: breakdown(rows, "department"),
    sectionData: breakdown(rows, "section"),
    yearData: breakdown(rows, "year_level"),
  };
}

export type AuditLogRow = {
  id: string;
  action: string;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  /** The signed-in staff account (actor_user_id), for the "By" column when no verified exporter was recorded. */
  actor: { display_name: string | null } | null;
};

export async function getAuditLog(eventId: string, page = 1, pageSize = 25) {
  const db = createAdminClient();
  const from = (page - 1) * pageSize;
  const { data, count } = await db
    .from("attendance_audit_logs")
    .select("id, action, reason, metadata, created_at, actor:profiles(display_name)", { count: "exact" })
    .eq("event_id", eventId)
    .order("created_at", { ascending: false })
    .range(from, from + pageSize - 1)
    .returns<AuditLogRow[]>();
  return { rows: data ?? [], total: count ?? 0 };
}

const NAME_SUFFIX = /^(jr|sr|ii|iii|iv|v)\.?$/i;
/** Particles that belong to the surname: "Juan Dela Cruz" files under "Dela Cruz", "Ana de los Reyes" under "de los Reyes". */
const SURNAME_PARTICLES = new Set(["de", "del", "dela", "delos", "san", "sta", "sta.", "santa"]);

/**
 * The part of a full name to alphabetize by. "Cruz, Juan" -> "Cruz"; otherwise the last word, without
 * a trailing Jr./Sr./II-V and with compound particles kept ("Juan P. Dela Cruz Jr." -> "Dela Cruz").
 * The first word is always treated as a given name, so a one- or two-word name never loses its surname.
 */
export function surnameSortKey(fullName: string): string {
  let name = fullName.replace(/\s+/g, " ").trim();
  const comma = name.indexOf(",");
  if (comma !== -1) {
    const after = name.slice(comma + 1).trim();
    // "Juan Dela Cruz, Jr." is a suffix after the comma, not "Surname, Given".
    if (!after.split(" ").every((w) => NAME_SUFFIX.test(w))) return name.slice(0, comma).trim();
    name = name.slice(0, comma).trim();
  }
  const words = name.split(" ").filter(Boolean);
  while (words.length > 1 && NAME_SUFFIX.test(words[words.length - 1])) words.pop();
  if (words.length <= 1) return words[0] ?? "";
  let start = words.length - 1;
  for (;;) {
    const prev = words[start - 1]?.toLowerCase();
    if (start - 2 >= 1 && (prev === "la" || prev === "los") && words[start - 2].toLowerCase() === "de") start -= 2;
    else if (start - 1 >= 1 && prev !== undefined && SURNAME_PARTICLES.has(prev)) start -= 1;
    else break;
  }
  return words.slice(start).join(" ");
}

// Case- and accent-insensitive ("dela Cruz" = "Dela Cruz", "Peña" next to "Pena"); same as localeCompare(…, "en", { sensitivity: "base" }).
const byName = new Intl.Collator("en", { sensitivity: "base" });

/** Decrypt one field for the export; a damaged value becomes a marker instead of failing the whole file. */
function decryptCell(envelope: string, field: (typeof FIELD)[FieldKey]): string {
  try {
    return tdesDecrypt(envelope, field);
  } catch {
    return "(unreadable)";
  }
}

/**
 * How many registrations an export of these filters holds, without reading or decrypting any of them: the
 * Participants list's own count (participant_list_view), so it can be written to the audit log up front.
 */
export async function countExportRows(eventId: string, filters: ParticipantFilterValues = NO_PARTICIPANT_FILTERS): Promise<number> {
  const query = createAdminClient().from("participant_list_view").select("id", { count: "exact", head: true }).eq("event_id", eventId);
  const { count, error } = await applyParticipantFilters(query, filters, "attendance_status");
  if (error) throw error;
  return count ?? 0;
}

export type ExportAuditMeta ={ verifiedEmail: string; verifiedName: string; reason: string };

const STATUS_TEXT: Record<string, string> = { absent: "Absent", checked_in: "Timed in", completed: "Completed" };
export const PDF_COLUMNS = ["#", "Reference", "Name", "Student ID", "Section", "Time In", "Time Out", "Status"] as const;

// Brand ink and the admin UI's table tints, as RGB for jsPDF.
const INK: [number, number, number] = [11, 46, 47];
const MUTED: [number, number, number] = [75, 99, 98];
const STRIPE: [number, number, number] = [243, 247, 246];
const RULE: [number, number, number] = [220, 231, 229];

/**
 * Attendance export with names and student IDs DECRYPTED, as a landscape A4 PDF: a summary block (event,
 * venue, date and time, applied filters, totals) over a table whose header repeats on every page, and a
 * "Confidential · Exported by …" footer naming the verified exporter on every page. Call it only after the
 * request is authorized (`records.decrypt`), verified and recorded in the audit log (see /api/reports/export).
 */
export async function exportAttendancePdf(
  eventId: string,
  filters: ParticipantFilterValues = NO_PARTICIPANT_FILTERS,
  auditMeta: ExportAuditMeta,
): Promise<{ pdf: Uint8Array; rowCount: number }> {
  const db = createAdminClient();
  // Same filter rules as the Participants list (participant-query.ts): the file holds exactly the rows on screen.
  // PostgREST returns at most REPORT_PAGE rows per request, so read page by page (a stable order keeps pages
  // from overlapping) instead of silently cutting a large event's file off at the first page.
  async function allRows(): Promise<ExportRow[]> {
    const rows: ExportRow[] = [];
    for (let from = 0; ; from += REPORT_PAGE) {
      const query = db
        .from("registrations")
        .select(
          "id, reference_code, participant_name_encrypted, student_id_encrypted, section, year_level, department, registration_status, registered_at, " +
            `${attendanceEmbed(filters)}(time_in_at, time_out_at, status)`,
        )
        .eq("event_id", eventId);
      const { data, error } = await applyParticipantFilters(query, filters)
        .order("registered_at")
        .order("id")
        .range(from, from + REPORT_PAGE - 1)
        .returns<ExportRow[]>();
      // Never hand out a silently empty or partial file when a read failed.
      if (error) throw error;
      rows.push(...(data ?? []));
      if (!data || data.length < REPORT_PAGE) return rows;
    }
  }
  const [list, event] = await Promise.all([allRows(), getEventById(eventId)]);
  const tz = event?.timezone ?? "Asia/Manila";
  const fmt = (iso: string | null | undefined) => formatExportDateTime(iso, tz);
  // Alphabetical by surname, so the file reads like a class list (names only exist decrypted, so sort here).
  const named = list
    .map((r) => {
      const name = decryptCell(r.participant_name_encrypted, FIELD.name);
      return { r, name, key: surnameSortKey(name) };
    })
    .sort((a, b) => byName.compare(a.key, b.key) || byName.compare(a.name, b.name) || a.r.reference_code.localeCompare(b.r.reference_code));

  let timedIn = 0;
  let timedOut = 0;
  const body = named.map(({ r, name }, i) => {
    const att = Array.isArray(r.attendance_records) ? r.attendance_records[0] : r.attendance_records;
    if (att?.time_in_at) timedIn++;
    if (att?.time_out_at) timedOut++;
    const status = r.registration_status === "cancelled" ? "Cancelled" : (STATUS_TEXT[att?.status ?? "absent"] ?? att?.status ?? "Absent");
    return [String(i + 1), r.reference_code, name, decryptCell(r.student_id_encrypted, FIELD.studentId), r.section ?? "", fmt(att?.time_in_at), fmt(att?.time_out_at), status];
  });

  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4", compress: true });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 36;
  const exportedAt = formatInZone(new Date().toISOString(), tz, { dateStyle: "medium", timeStyle: "short" });
  doc.setProperties({ title: `Attendance: ${event?.name ?? "Event"}`, subject: "Confidential attendance export", creator: "AttendSure" });

  // Summary block: event, venue, when, filters.
  let y = margin + 6;
  doc.setFont("helvetica", "bold").setFontSize(16).setTextColor(...INK);
  const title = doc.splitTextToSize(event?.name ?? "Event", pageW - margin * 2) as string[];
  doc.text(title, margin, y + 10);
  y += 10 + title.length * 18;
  const when = event ? `${formatInZone(event.starts_at, tz, { dateStyle: "full" })} · ${formatTimeRange(event.starts_at, event.ends_at, tz)}` : "";
  const chips = describeFilters(filters);
  const details: [string, string][] = [
    ["Venue", event?.venue || "—"],
    ["Date & time", when || "—"],
    ["Filters", chips.length ? chips.join(" · ") : "All participants"],
  ];
  doc.setFontSize(9.5);
  for (const [label, value] of details) {
    doc.setFont("helvetica", "bold").setTextColor(...MUTED).text(label, margin, y);
    const lines = doc.splitTextToSize(value, pageW - margin * 2 - 80) as string[];
    doc.setFont("helvetica", "normal").setTextColor(...INK).text(lines, margin + 80, y);
    y += lines.length * 13;
  }
  // Totals as a row of tiles.
  y += 6;
  const totals: [string, number][] = [
    ["Registered", body.length],
    ["Timed In", timedIn],
    ["Timed Out", timedOut],
    ["Absent", body.length - timedIn],
  ];
  const gap = 10;
  const tileW = (pageW - margin * 2 - gap * (totals.length - 1)) / totals.length;
  totals.forEach(([label, n], i) => {
    const x = margin + i * (tileW + gap);
    doc.setFillColor(...STRIPE).setDrawColor(...RULE).roundedRect(x, y, tileW, 40, 6, 6, "FD");
    doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...MUTED).text(label.toUpperCase(), x + 12, y + 15);
    doc.setFont("helvetica", "bold").setFontSize(15).setTextColor(...INK).text(n.toLocaleString("en-US"), x + 12, y + 33);
  });
  y += 40 + 14;

  autoTable(doc, {
    startY: y,
    head: [[...PDF_COLUMNS]],
    body,
    showHead: "everyPage",
    margin: { top: margin, left: margin, right: margin, bottom: margin + 14 },
    theme: "grid",
    styles: { font: "helvetica", fontSize: 8.5, cellPadding: 4, textColor: INK, lineColor: RULE, lineWidth: 0.5, overflow: "linebreak", valign: "middle" },
    headStyles: { fillColor: INK, textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: STRIPE },
    columnStyles: {
      0: { cellWidth: 28, halign: "right" },
      1: { cellWidth: 92, font: "courier" },
      3: { cellWidth: 74, font: "courier" },
      4: { cellWidth: 60 },
      5: { cellWidth: 98 },
      6: { cellWidth: 98 },
      7: { cellWidth: 66 },
    },
  });
  if (body.length === 0) {
    const finalY = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 20;
    doc.setFont("helvetica", "italic").setFontSize(9.5).setTextColor(...MUTED).text("No registrations match these filters.", margin, finalY + 18);
  }

  // Footer on every page, once the page count is known.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...RULE).setLineWidth(0.5).line(margin, pageH - margin + 2, pageW - margin, pageH - margin + 2);
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(...MUTED);
    const footer = `Confidential · Exported by ${auditMeta.verifiedName} (${auditMeta.verifiedEmail}) · ${exportedAt} · Page ${p} of ${pages}`;
    doc.text((doc.splitTextToSize(footer, pageW - margin * 2) as string[])[0], margin, pageH - margin + 14);
  }

  return { pdf: new Uint8Array(doc.output("arraybuffer")), rowCount: list.length };
}
