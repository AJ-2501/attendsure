import "server-only";
import { studentIdDigest } from "@/lib/crypto/tokens";
import { parseParticipantSearch, type ParticipantFilterValues } from "@/lib/participant-filters";

/**
 * The attendance embed for a registrations query. Filtering on an embedded column only narrows the
 * parent rows (and the count) with an inner join, so a status filter needs `!inner`.
 */
export function attendanceEmbed(f: Pick<ParticipantFilterValues, "status">) {
  return f.status ? "attendance_records!inner" : "attendance_records";
}

/** The filter methods used below, as every Supabase/PostgREST filter builder has them. */
interface Filterable<T> {
  eq(column: string, value: string): T;
  neq(column: string, value: string): T;
  ilike(column: string, pattern: string): T;
}

/**
 * The Participants filters as a registrations query. Shared by the list and the CSV export so an
 * export always contains exactly the rows the admin was looking at. Expects normalized filters
 * (normalizeParticipantFilters): only known colleges, sections and statuses reach the database.
 */
export function applyParticipantFilters<T extends Filterable<T>>(
  query: T,
  f: ParticipantFilterValues,
  /** Where the attendance status lives: the embedded record, or the flattened participant_list_view column. */
  statusColumn: "attendance_records.status" | "attendance_status" = "attendance_records.status",
): T {
  let q = query;
  // Exact matches use the (event_id, section) index.
  if (f.department) q = q.eq("department", f.department);
  if (f.yearLevel) q = q.eq("year_level", f.yearLevel);
  if (f.section) q = q.eq("section", f.section);
  // Search never decrypts: student IDs match by keyed lookup digest (indexed), otherwise by reference code.
  const search = parseParticipantSearch(f.q);
  if (search?.kind === "studentId") q = q.eq("student_id_lookup_digest", studentIdDigest(search.studentId));
  else if (search?.kind === "reference") q = q.ilike("reference_code", `%${search.term}%`);
  else if (search?.kind === "noMatch") q = q.eq("reference_code", ""); // no reference code is empty: no rows
  // Attendance statuses live on the attendance record; cancelled registrations never count as arrived/completed.
  if (f.status) q = q.eq(statusColumn, f.status).neq("registration_status", "cancelled");
  return q;
}
