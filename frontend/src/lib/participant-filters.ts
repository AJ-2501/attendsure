import { z } from "zod";
import {
  auditReasonField,
  decryptedByField,
  DEPARTMENTS,
  departmentOfSection,
  isDepartment,
  SECTION_GROUPS_BY_DEPARTMENT,
  type Department,
} from "@/lib/schemas";

/** Attendance status values the participants list can filter by (cancelled registrations aren't a filter option). */
export const PARTICIPANT_STATUSES = ["absent", "checked_in", "completed"] as const;

export const STATUS_LABEL: Record<(typeof PARTICIPANT_STATUSES)[number], string> = {
  absent: "Not arrived",
  checked_in: "Timed in",
  completed: "Completed",
};

export interface ParticipantFilterValues {
  q: string;
  department: Department | "";
  section: string;
  status: string;
}

/**
 * Clean filter values from the URL: unknown colleges, sections and statuses are dropped (never sent to
 * the database), and a section is kept only if it belongs to the chosen college.
 */
export function normalizeParticipantFilters(raw: { q?: string | null; department?: string | null; section?: string | null; status?: string | null }): ParticipantFilterValues {
  const department = isDepartment(raw.department) ? raw.department : "";
  const section = raw.section?.trim().toUpperCase() ?? "";
  const sectionDept = section ? departmentOfSection(section) : null;
  const status = (PARTICIPANT_STATUSES as readonly string[]).includes(raw.status ?? "") ? raw.status! : "";
  return {
    q: raw.q?.trim() ?? "",
    department,
    section: sectionDept && (!department || sectionDept === department) ? section : "",
    status,
  };
}

/** Section dropdown groups: the chosen college's, or every college's when "All" is selected. */
export function sectionGroupsFor(department: string) {
  const depts = isDepartment(department) ? [department] : DEPARTMENTS;
  return depts.flatMap((d) => SECTION_GROUPS_BY_DEPARTMENT[d]);
}

/** The section to keep after switching college: cleared when it belongs to a different one. */
export function sectionAfterDepartmentChange(section: string, department: string): string {
  if (!section || !department) return section;
  return departmentOfSection(section) === department ? section : "";
}

export const hasActiveFilters = (f: ParticipantFilterValues) => Boolean(f.q || f.department || f.section || f.status);

/** True when two sets of filters would show the same results. */
export const sameFilters = (a: ParticipantFilterValues, b: ParticipantFilterValues) =>
  a.q === b.q && a.department === b.department && a.section === b.section && a.status === b.status;

export type ParticipantSearch =
  | { kind: "studentId"; studentId: string }
  | { kind: "reference"; term: string }
  /** Text that can't match any reference code (e.g. only symbols): return no rows rather than all. */
  | { kind: "noMatch" };

/**
 * Search without decrypting: a 10-digit student ID (spaces/dashes ignored) is matched by its keyed
 * lookup digest; anything else is matched against the reference code. Names are encrypted and not
 * searchable here; they appear only in the audited CSV export.
 */
export function parseParticipantSearch(q: string | null | undefined): ParticipantSearch | null {
  const raw = (q ?? "").normalize("NFKC").trim();
  if (!raw) return null;
  const compact = raw.replace(/[\s-]+/g, "");
  if (/^\d{10}$/.test(compact)) return { kind: "studentId", studentId: compact };
  // Reference codes are A-Z, 0-9 and dashes: dropping everything else also keeps LIKE wildcards (% _) out.
  const term = raw.toUpperCase().replace(/[^A-Z0-9-]/g, "");
  return term ? { kind: "reference", term } : { kind: "noMatch" };
}

/** Query string for the participants page; empty values (and page 1) are left out. */
export function participantsQuery(eventId: string, f: ParticipantFilterValues, page = 1): string {
  const sp = new URLSearchParams();
  if (eventId) sp.set("event", eventId);
  if (f.q) sp.set("q", f.q);
  if (f.department) sp.set("department", f.department);
  if (f.section) sp.set("section", f.section);
  if (f.status) sp.set("status", f.status);
  if (page > 1) sp.set("page", String(page));
  return sp.toString();
}

/** Readable summary of active filters, e.g. ["College of Nursing", "BSN-2B", "Completed", "Search: SA-K7QM"]. */
export function describeFilters(f: ParticipantFilterValues): string[] {
  return [
    f.department,
    f.section,
    f.status ? (STATUS_LABEL as Record<string, string>)[f.status] ?? f.status : "",
    f.q ? `Search: ${f.q}` : "",
  ].filter(Boolean);
}

const rawFilterField = z.string().max(80).optional();

/**
 * Attendance CSV export: it contains decrypted names and student IDs, so it is always attributed and
 * audited. `filters` are the Participants filters the admin applied; unknown values are dropped (same
 * rules as the list), so the file holds exactly the rows on screen.
 */
export const exportCsvSchema = z.object({
  eventId: z.string().uuid("Select an event"),
  decryptedBy: decryptedByField,
  reason: auditReasonField,
  filters: z
    .object({ q: rawFilterField, department: rawFilterField, section: rawFilterField, status: rawFilterField })
    .optional()
    .transform((f) => normalizeParticipantFilters(f ?? {})),
});
export type ExportCsvInput = z.input<typeof exportCsvSchema>;

const STATUS_SLUG: Record<string, string> = { absent: "not-arrived", checked_in: "timed-in", completed: "completed" };
const COLLEGE_SLUG: Record<string, string> = { "College of Nursing": "nursing", "College of Pharmacy": "pharmacy" };

/**
 * Readable file-name tag for the applied filters: "bsn-2b", "nursing-completed", "filtered" (a search is
 * never put in the name, since it may be a student ID). Empty when nothing is filtered.
 */
export function filterSlug(f: ParticipantFilterValues): string {
  const parts = [f.section ? f.section.toLowerCase() : f.department ? COLLEGE_SLUG[f.department] : "", STATUS_SLUG[f.status] ?? ""];
  if (f.q) parts.push("filtered");
  return parts.filter(Boolean).join("-");
}

/** Filters as recorded in the audit log. A student-ID search is logged by kind only, never the ID itself. */
export function auditFilters(f: ParticipantFilterValues) {
  const search = parseParticipantSearch(f.q);
  return {
    department: f.department || null,
    section: f.section || null,
    status: f.status || null,
    q: search?.kind === "studentId" ? "[student ID]" : f.q || null,
  };
}
