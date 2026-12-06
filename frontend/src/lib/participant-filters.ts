import { z } from "zod";
import {
  accessCodeField,
  auditReasonField,
  DEPARTMENTS,
  departmentOfSection,
  isDepartment,
  SECTION_GROUPS_BY_DEPARTMENT,
  YEAR_LEVELS,
  yearLevelFromSection,
  type Department,
  type YearLevel,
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
  yearLevel: YearLevel | "";
  section: string;
  status: string;
}

export const NO_PARTICIPANT_FILTERS: ParticipantFilterValues = { q: "", department: "", yearLevel: "", section: "", status: "" };

export const isYearLevel = (v: string | null | undefined): v is YearLevel => (YEAR_LEVELS as readonly string[]).includes(v ?? "");

/** True when a known `section` fits the chosen college and year level (blank filters fit anything). */
function sectionFits(section: string, department: string, yearLevel: string): boolean {
  const sectionDept = departmentOfSection(section);
  if (!sectionDept) return false;
  if (department && sectionDept !== department) return false;
  return !yearLevel || yearLevelFromSection(section) === yearLevel;
}

/**
 * Clean filter values from the URL: unknown colleges, year levels, sections and statuses are dropped
 * (never sent to the database), and a section is kept only if it fits the chosen college and year level.
 */
export function normalizeParticipantFilters(raw: {
  q?: string | null;
  department?: string | null;
  yearLevel?: string | null;
  section?: string | null;
  status?: string | null;
}): ParticipantFilterValues {
  const department = isDepartment(raw.department) ? raw.department : "";
  const yearLevel = isYearLevel(raw.yearLevel) ? raw.yearLevel : "";
  const section = raw.section?.trim().toUpperCase() ?? "";
  const status = (PARTICIPANT_STATUSES as readonly string[]).includes(raw.status ?? "") ? raw.status! : "";
  return {
    q: raw.q?.trim() ?? "",
    department,
    yearLevel,
    section: section && sectionFits(section, department, yearLevel) ? section : "",
    status,
  };
}

/**
 * Section dropdown groups: the chosen college's (every college's for "All"), narrowed to the chosen
 * year level when there is one. Groups left without sections are dropped.
 */
export function sectionGroupsFor(department: string, yearLevel = "") {
  const depts = isDepartment(department) ? [department] : DEPARTMENTS;
  return depts
    .flatMap((d) => SECTION_GROUPS_BY_DEPARTMENT[d])
    .map((g) => (yearLevel ? { ...g, sections: g.sections.filter((s) => yearLevelFromSection(s) === yearLevel) } : g))
    .filter((g) => g.sections.length > 0);
}

/** The section to keep after switching college: cleared when it belongs to a different one. */
export function sectionAfterDepartmentChange(section: string, department: string): string {
  if (!section || !department) return section;
  return departmentOfSection(section) === department ? section : "";
}

/** The section to keep after switching year level: cleared when it's from another year. */
export function sectionAfterYearLevelChange(section: string, yearLevel: string): string {
  if (!section || !yearLevel) return section;
  return yearLevelFromSection(section) === yearLevel ? section : "";
}

export const hasActiveFilters = (f: ParticipantFilterValues) => Boolean(f.q || f.department || f.yearLevel || f.section || f.status);

/** True when two sets of filters would show the same results. */
export const sameFilters = (a: ParticipantFilterValues, b: ParticipantFilterValues) =>
  a.q === b.q && a.department === b.department && a.yearLevel === b.yearLevel && a.section === b.section && a.status === b.status;

export type ParticipantSearch =
  | { kind: "studentId"; studentId: string }
  | { kind: "reference"; term: string }
  /** Text that can't match any reference code (e.g. only symbols): return no rows rather than all. */
  | { kind: "noMatch" };

/**
 * Search without decrypting: a 10-digit student ID (spaces/dashes ignored) is matched by its keyed
 * lookup digest; anything else is matched against the reference code. Names are encrypted and not
 * searchable here; they appear only in the audited PDF export.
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

/** True when `q` would be searched as a student ID (and so must never be written into a URL). */
export const isStudentIdSearch = (q: string | null | undefined) => parseParticipantSearch(q)?.kind === "studentId";

/**
 * Query string for the participants (and reports) page; empty values (and page 1) are left out.
 * A student-ID search is never put in the URL as text: it travels only as `sealedQ` (see
 * sealSearchTerm), and is dropped when no sealed token is given.
 */
export function participantsQuery(eventId: string, f: ParticipantFilterValues, page = 1, sealedQ?: string): string {
  const sp = new URLSearchParams();
  if (eventId) sp.set("event", eventId);
  if (f.q && !isStudentIdSearch(f.q)) sp.set("q", f.q);
  else if (f.q && sealedQ) sp.set("qs", sealedQ);
  if (f.department) sp.set("department", f.department);
  if (f.yearLevel) sp.set("yearLevel", f.yearLevel);
  if (f.section) sp.set("section", f.section);
  if (f.status) sp.set("status", f.status);
  if (page > 1) sp.set("page", String(page));
  return sp.toString();
}

/** Readable summary of active filters, e.g. ["College of Nursing", "2nd Year", "Completed", "Search: SA-K7QM"]. */
export function describeFilters(f: ParticipantFilterValues): string[] {
  return [
    f.department,
    // A section already names its year.
    f.section ? "" : f.yearLevel,
    f.section,
    f.status ? (STATUS_LABEL as Record<string, string>)[f.status] ?? f.status : "",
    f.q ? `Search: ${f.q}` : "",
  ].filter(Boolean);
}

const rawFilterField = z.string().max(80).optional();

/**
 * Attendance PDF export: it contains decrypted names and student IDs, so it is always attributed (a verified
 * @ua.edu.ph Google account plus the access code emailed to it) and audited. `filters` are the Participants /
 * Reports filters the admin applied; unknown values are dropped (same rules as the list), so the file holds
 * exactly the rows on screen.
 */
export const exportPdfSchema = z.object({
  eventId: z.string().uuid("Select an event"),
  accessCode: accessCodeField,
  reason: auditReasonField,
  filters: z
    .object({ q: rawFilterField, department: rawFilterField, yearLevel: rawFilterField, section: rawFilterField, status: rawFilterField })
    .optional()
    .transform((f) => normalizeParticipantFilters(f ?? {})),
});
export type ExportPdfInput = z.input<typeof exportPdfSchema>;

const STATUS_SLUG: Record<string, string> = { absent: "not-arrived", checked_in: "timed-in", completed: "completed" };
const COLLEGE_SLUG: Record<string, string> = { "College of Nursing": "nursing", "College of Pharmacy": "pharmacy" };

/**
 * Readable file-name tag for the applied filters: "bsn-2b", "nursing-year-2-completed", "filtered" (a
 * search is never put in the name, since it may be a student ID). Empty when nothing is filtered.
 */
export function filterSlug(f: ParticipantFilterValues): string {
  // "2nd Year" -> "year-2"; a section already names its college and year.
  const scope = f.section
    ? [f.section.toLowerCase()]
    : [f.department ? COLLEGE_SLUG[f.department] : "", f.yearLevel ? `year-${f.yearLevel.charAt(0)}` : ""];
  const parts = [...scope, STATUS_SLUG[f.status] ?? ""];
  if (f.q) parts.push("filtered");
  return parts.filter(Boolean).join("-");
}

/** Filters as recorded in the audit log. A student-ID search is logged by kind only, never the ID itself. */
export function auditFilters(f: ParticipantFilterValues) {
  const search = parseParticipantSearch(f.q);
  return {
    department: f.department || null,
    year_level: f.yearLevel || null,
    section: f.section || null,
    status: f.status || null,
    q: search?.kind === "studentId" ? "[student ID]" : f.q || null,
  };
}
