import { z } from "zod";
import { normalizeUsername, USERNAME_REGEX } from "@/lib/auth/staff-username";

/** Collapse whitespace, trim, and title-case each word (keeps particles like "dela" lowercase-safe). */
export function normalizeName(input: string): string {
  return input
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/(^|[\s\-'’.])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

export function normalizeStudentId(input: string): string {
  return input.normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}

export function normalizeSection(input: string): string {
  return input.normalize("NFKC").replace(/\s+/g, " ").trim().toUpperCase();
}

/** Collapse whitespace and match a known college case-insensitively (e.g. "college of nursing" → "College of Nursing"). */
export function normalizeDepartment(input: string): string {
  const s = input.replace(/\s+/g, " ").trim();
  return DEPARTMENTS.find((d) => d.toLowerCase() === s.toLowerCase()) ?? s;
}

/** Fixed for every event: a 10-digit UA student ID and a school (@ua.edu.ph) email. */
export const STUDENT_ID_PATTERN = "^[0-9]{10}$";

export const requiredFieldsSchema = z.object({
  department: z.boolean().default(true),
  year_level: z.boolean().default(true),
  // Always required: older events stored false, so it is forced on rather than read.
  email: z.boolean().optional().transform(() => true),
});

/** Registration rules with the fixed ID pattern and school-email requirement applied. */
export function withFixedRules<T extends { department: boolean; year_level: boolean }>(requiredFields: T) {
  return { studentIdPattern: STUDENT_ID_PATTERN, requiredFields: { department: requiredFields.department, year_level: requiredFields.year_level, email: true } };
}
export type RequiredFields = z.infer<typeof requiredFieldsSchema>;

/** Registration rules every new event gets (no longer edited in the event form). */
export const DEFAULT_REQUIRED_FIELDS = { department: true, year_level: true };
export const STUDENT_ID_HINT = "e.g. 2020001234 (10 digits, no dash)";

export const YEAR_LEVELS = ["1st Year", "2nd Year", "3rd Year", "4th Year"] as const;
export type YearLevel = (typeof YEAR_LEVELS)[number];

export const DEPARTMENTS = ["College of Nursing", "College of Pharmacy"] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const isDepartment = (v: string | null | undefined): v is Department => DEPARTMENTS.includes(v as Department);
export const isYearLevel = (v: string | null | undefined): v is YearLevel => (YEAR_LEVELS as readonly string[]).includes(v ?? "");

/** Short college names for group headings ("Nursing · 2nd Year"). */
export const DEPARTMENT_SHORT: Record<Department, string> = { "College of Nursing": "Nursing", "College of Pharmacy": "Pharmacy" };

/** A section admins manage under Admin → Sections. Inactive ones stay known (past records) but can't be picked. */
export interface SectionOption {
  code: string;
  department: Department;
  yearLevel: YearLevel;
  active: boolean;
}
/** Every known section, in dropdown order (college, then year level, then code). */
export type SectionCatalog = readonly SectionOption[];

/** College, then year level, then code with numbers compared as numbers ("BSN-1B" before "BSN-1C", "S2" before "S10"). */
export function sortSections<T extends Pick<SectionOption, "code" | "department" | "yearLevel">>(list: readonly T[]): T[] {
  return [...list].sort(
    (a, b) =>
      DEPARTMENTS.indexOf(a.department) - DEPARTMENTS.indexOf(b.department) ||
      YEAR_LEVELS.indexOf(a.yearLevel) - YEAR_LEVELS.indexOf(b.yearLevel) ||
      a.code.localeCompare(b.code, "en", { numeric: true }),
  );
}

const seed = (department: Department, yearLevel: YearLevel, codes: string[]) => codes.map((code) => ({ code, department, yearLevel, active: true }));

/**
 * The sections offered before Admin → Sections existed. Migration 20261210000019 seeds the table with
 * them; the app falls back to this list only while that migration hasn't been run.
 */
export const DEFAULT_SECTIONS: SectionCatalog = [
  ...seed("College of Nursing", "1st Year", ["BSN-1A", "BSN-1B", "BSN-1C", "BSN-1D", "BSN-1E", "BSN-1F", "BSN-1G"]),
  ...seed("College of Nursing", "2nd Year", ["BSN-2A", "BSN-2B", "BSN-2C", "BSN-2D", "BSN-2E", "BSN-2F"]),
  ...seed("College of Nursing", "3rd Year", ["BSN-3A", "BSN-3B", "BSN-3C", "BSN-3D"]),
  ...seed("College of Nursing", "4th Year", ["BSN-4A", "BSN-4B", "BSN-4C", "BSN-4D"]),
  ...seed("College of Pharmacy", "1st Year", ["PHARMA-1A"]),
  ...seed("College of Pharmacy", "2nd Year", ["PHARMA-2A"]),
  ...seed("College of Pharmacy", "3rd Year", ["PHARMA-3A"]),
  ...seed("College of Pharmacy", "4th Year", ["PHARMA-4A"]),
];

/** Prefix for a college's sections when a year has none to learn from: "BSN-" + 1 → "BSN-1". */
const DEFAULT_SECTION_STEM: Record<Department, string> = { "College of Nursing": "BSN-", "College of Pharmacy": "PHARMA-" };
/** "BSN-1A" → ["BSN-1", "A"]: a name ending in a digit and one letter. Other names ("NURSING IRREG") have no prefix. */
const LETTERED = /^(.*\d)([A-Z])$/;

/**
 * What a new section in this college and year most likely starts with ("BSN-1"), so the admin only types
 * the letter: the prefix most of that year's sections share, else the college's usual one. Empty until both
 * are chosen. `next` is the first letter after the ones taken ("H" after BSN-1A to BSN-1G), if any is left.
 */
export function suggestSectionCode(sections: SectionCatalog, department: string, yearLevel: string): { prefix: string; next: string | null } {
  if (!isDepartment(department) || !isYearLevel(yearLevel)) return { prefix: "", next: null };
  const counts = new Map<string, number>();
  for (const s of sections) {
    const m = s.department === department && s.yearLevel === yearLevel ? LETTERED.exec(s.code) : null;
    if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  const learned = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const prefix = learned ?? `${DEFAULT_SECTION_STEM[department]}${YEAR_LEVELS.indexOf(yearLevel) + 1}`;
  // Codes are unique across colleges (and hidden sections keep theirs), so every section counts as taken.
  const taken = new Set(sections.map((s) => s.code));
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const free = [...letters].filter((l) => !taken.has(prefix + l));
  // After the last letter in use; a gap (a deleted BSN-1C) only once Z is taken.
  const last = Math.max(-1, ...[...letters].map((l, i) => (taken.has(prefix + l) ? i : -1)));
  const next = free.find((l) => letters.indexOf(l) > last) ?? free[0] ?? null;
  return { prefix, next };
}

/**
 * The section name after the college or year changes: a name still on the old prefix moves to the new one,
 * keeping what was typed after it ("BSN-1H" → "BSN-2H"); a blank name gets the new prefix; a custom name stays.
 */
export function swapSectionPrefix(code: string, oldPrefix: string, newPrefix: string): string {
  const typed = normalizeSection(code);
  if (!typed) return newPrefix;
  // Only letters may follow the prefix: "BSN-10A" is not "BSN-1" + "0A".
  if (oldPrefix && typed.startsWith(oldPrefix) && /^[A-Z]*$/.test(typed.slice(oldPrefix.length))) return newPrefix + typed.slice(oldPrefix.length);
  return code;
}

/** The sections students may pick (forms and their validation). Filters and reports use the whole catalog. */
export const activeSections = (sections: SectionCatalog): SectionCatalog => sections.filter((s) => s.active);

const findSection = (sections: SectionCatalog, code: string) => sections.find((s) => s.code === code);

/** Every section a college offers, in dropdown order. */
export function sectionsOf(sections: SectionCatalog, department: string | null | undefined): string[] {
  return isDepartment(department) ? sections.filter((s) => s.department === department).map((s) => s.code) : [];
}

/** The college a section belongs to, if it is a known section. */
export function departmentOfSection(sections: SectionCatalog, section: string): Department | null {
  return findSection(sections, section)?.department ?? null;
}

/**
 * Section dropdown groups, one per college and year level ("Nursing · 2nd Year"): the chosen college's
 * (every college's when blank), narrowed to the chosen year level when there is one. Empty groups are left out.
 */
export function sectionGroupsFor(sections: SectionCatalog, department: string, yearLevel = "") {
  const groups: { label: string; sections: string[] }[] = [];
  for (const s of sections) {
    if ((isDepartment(department) && s.department !== department) || (yearLevel && s.yearLevel !== yearLevel)) continue;
    const label = `${DEPARTMENT_SHORT[s.department]} · ${s.yearLevel}`;
    const last = groups[groups.length - 1];
    if (last?.label === label) last.sections.push(s.code);
    else groups.push({ label, sections: [s.code] });
  }
  return groups;
}

/** The retired combined college. Never stored again: the schemas only accept DEPARTMENTS, and the DB rejects it. */
export const LEGACY_DEPARTMENT = "College of Nursing and Pharmacy";

export const isLegacyDepartment = (v: unknown): boolean =>
  typeof v === "string" && v.replace(/\s+/g, " ").trim().toLowerCase() === LEGACY_DEPARTMENT.toLowerCase();

/**
 * Server-side, before validation: replace the legacy college with the one the section belongs to
 * (blank when the section is unknown too, so validation asks the student to pick). Lets a stale saved
 * profile or an old form register normally instead of failing, while the strict schemas stay unchanged.
 */
export function resolveLegacyDepartment<T>(raw: T, sections: SectionCatalog): T {
  if (!raw || typeof raw !== "object") return raw;
  const r = raw as { department?: unknown; section?: unknown };
  if (!isLegacyDepartment(r.department)) return raw;
  const section = typeof r.section === "string" ? normalizeSection(r.section) : "";
  return { ...raw, department: departmentOfSection(sections, section) ?? "" };
}

/** The year level a section belongs to (set under Admin → Sections); null for anything that isn't a known section. */
export function yearLevelFromSection(sections: SectionCatalog, section: string): YearLevel | null {
  return findSection(sections, section)?.yearLevel ?? null;
}

/**
 * For prefilling a form from saved data: keep the college and section only if they are still valid
 * (legacy values such as "College of Nursing and Pharmacy", a free-typed section or one an admin has
 * since removed come back empty).
 */
export function currentDepartmentAndSection(sections: SectionCatalog, department: string | null | undefined, section: string | null | undefined) {
  const d = normalizeDepartment(department ?? "");
  const dept = isDepartment(d) ? d : "";
  const sec = normalizeSection(section ?? "");
  return { department: dept, section: dept && sectionsOf(sections, dept).includes(sec) ? sec : "" };
}

const DEPARTMENT_REQUIRED = "Select your college or department";
const SECTION_REQUIRED = "Select your year level & section";

const departmentField = z.string().transform(normalizeDepartment).pipe(z.enum(DEPARTMENTS, { message: DEPARTMENT_REQUIRED }));
const sectionField = z.string().transform(normalizeSection).pipe(z.string().min(1, SECTION_REQUIRED).max(40));
/** Ignored on input: the year level always comes from the chosen section. */
const derivedYearLevelField = z.string().optional();

/** Cross-field rule: the section must be one the chosen college offers. Without a college, any known section. */
const checkSectionForDepartment = (sections: SectionCatalog) => (v: { department?: string; section: string }, ctx: z.RefinementCtx) => {
  if (!v.section) return;
  if (v.department && isDepartment(v.department)) {
    if (!sectionsOf(sections, v.department).includes(v.section)) {
      ctx.addIssue({ code: "custom", path: ["section"], message: `Pick a ${v.department} section from the list` });
    }
  } else if (!departmentOfSection(sections, v.section)) {
    ctx.addIssue({ code: "custom", path: ["section"], message: SECTION_REQUIRED });
  }
};

/** Fill the year level from the (already validated) section. */
const deriveYearLevel =
  (sections: SectionCatalog) =>
  <T extends { section: string }>(v: T): Omit<T, "yearLevel"> & { yearLevel: YearLevel } => ({ ...v, yearLevel: yearLevelFromSection(sections, v.section) as YearLevel });

export const STUDENT_EMAIL_DOMAIN = "ua.edu.ph";
export const STUDENT_EMAIL_EXAMPLE = "initialssurname.student@ua.edu.ph";
export const STUDENT_EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+\.student@ua\.edu\.ph$/i;

export interface RegistrationRules {
  studentIdPattern: string;
  studentIdHint: string;
  requiredFields: RequiredFields;
  emailDomain?: string | null;
}

/** Base shape used by the client form (rules applied via buildRegistrationSchema). */
export const registrationBaseSchema = z.object({
  eventId: z.string().uuid({ message: "Select an event" }),
  fullName: z.string(),
  studentId: z.string(),
  section: z.string(),
  department: z.string().optional().default(""),
  yearLevel: z.string().optional().default(""),
  email: z.string().optional().default(""),
  consent: z.literal(true, { message: "You must agree to the data privacy notice" }),
});
export type RegistrationInput = z.input<typeof registrationBaseSchema>;

export function safePattern(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch {
    return /^[A-Z0-9-]{4,20}$/;
  }
}

/** `sections`: the ones students may pick (activeSections). */
export function buildRegistrationSchema(rules: RegistrationRules, sections: SectionCatalog) {
  const idRe = safePattern(rules.studentIdPattern);
  const rf = rules.requiredFields;
  return registrationBaseSchema
    .extend({
      fullName: z
        .string()
        .transform(normalizeName)
        .pipe(
          z
            .string()
            .min(3, "Enter your full name")
            .max(120, "Name is too long")
            .regex(/\S\s+\S/, "Enter your first and last name")
            .regex(/^[\p{L}][\p{L}\s.'’-]*$/u, "Name may only contain letters, spaces, periods, hyphens and apostrophes"),
        ),
      studentId: z
        .string()
        .transform(normalizeStudentId)
        .pipe(z.string().min(1, "Student ID is required").max(32).regex(idRe, `Invalid student ID. ${rules.studentIdHint}`)),
      section: sectionField,
      department: z
        .string()
        .optional()
        .default("")
        .transform(normalizeDepartment)
        .pipe(rf.department ? z.enum(DEPARTMENTS, { message: DEPARTMENT_REQUIRED }) : z.union([z.enum(DEPARTMENTS, { message: DEPARTMENT_REQUIRED }), z.literal("")])),
      // The merged "Year level & section" dropdown sends no year level: it is derived below, so it is always present.
      yearLevel: derivedYearLevelField,
      email: z
        .string()
        .optional()
        .default("")
        .transform((s) => s.trim().toLowerCase())
        .pipe(
          rf.email
            ? z
                .string()
                .min(1, "Email is required")
                .email("Enter a valid email")
                .regex(STUDENT_EMAIL_REGEX, `Use your university email (e.g. ${STUDENT_EMAIL_EXAMPLE})`)
            : z.union([
                z
                  .string()
                  .email("Enter a valid email")
                  .regex(STUDENT_EMAIL_REGEX, `Use your university email (e.g. ${STUDENT_EMAIL_EXAMPLE})`),
                z.literal(""),
              ]),
        ),
    })
    .superRefine((v, ctx) => {
      checkSectionForDepartment(sections)(v, ctx);
      if (rules.emailDomain && v.email && !v.email.endsWith(`@${rules.emailDomain}`)) {
        ctx.addIssue({ code: "custom", path: ["email"], message: `Use your @${rules.emailDomain} school email` });
      }
    })
    // Walk-in forms may leave the college blank when it isn't required: it follows from the section.
    .transform((v) => deriveYearLevel(sections)({ ...v, department: v.department || departmentOfSection(sections, v.section) || "" }));
}
export type RegistrationParsed = z.output<ReturnType<typeof buildRegistrationSchema>>;

export const attendanceActionSchema = z.enum(["time_in", "time_out"]);
export type AttendanceAction = z.infer<typeof attendanceActionSchema>;

export const scanRequestSchema = z.object({
  eventId: z.string().uuid(),
  /** "auto" = use the action the QR was issued for (time-in pass vs time-out pass). */
  action: z.union([attendanceActionSchema, z.literal("auto")]),
  token: z.string().min(1).max(200),
  idempotencyKey: z.string().uuid(),
});

export const manualAttendanceSchema = z.object({
  eventId: z.string().uuid(),
  registrationId: z.string().uuid(),
  action: attendanceActionSchema,
  reason: z.string().trim().min(5, "Provide a reason (min 5 characters)").max(500),
  idempotencyKey: z.string().uuid(),
});

export const lookupSchema = z.object({
  eventId: z.string().uuid("Select an event"),
  query: z.string().trim().min(3, "Enter a student ID or reference code (at least 3 characters)").max(40, "Search query is too long"),
});

export const correctionSchema = z
  .object({
    registrationId: z.string().uuid(),
    timeIn: z.string().datetime({ offset: true }).nullable(),
    timeOut: z.string().datetime({ offset: true }).nullable(),
    reason: z.string().trim().min(5, "Provide a reason (min 5 characters)").max(500),
  })
  .refine((v) => !v.timeIn || !v.timeOut || new Date(v.timeOut).getTime() >= new Date(v.timeIn).getTime(), {
    path: ["timeOut"],
    message: "Time out cannot be earlier than time in",
  });

/**
 * The one-time code emailed after Google verification for a PDF export: 8 letters/digits, typed with or
 * without the dash or spaces it is shown with ("ABCD-EFGH"), any case.
 */
export const accessCodeField = z
  .string({ error: "Enter the 8-character code from your email" })
  .transform((s) => s.normalize("NFKC").replace(/[\s-]+/g, "").toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{8}$/, "Enter the 8-character code from your email"));

export const auditReasonField = z.string().trim().min(5, "Provide a reason (min 5 characters)").max(500, "Reason is too long (max 500 characters)");

// exportPdfSchema lives in participant-filters.ts: it normalizes the Participants filters, which build on this file.

export const reissueSchema = z.object({
  registrationId: z.string().uuid(),
  action: attendanceActionSchema,
  reason: z.string().trim().min(5, "Provide a reason (min 5 characters)").max(500),
});

/** Revoke one kind of pass, or every live pass when `action` is null/omitted. */
export const revokeSchema = reissueSchema.extend({
  action: attendanceActionSchema.nullable().default(null),
});

const dt =z.string().datetime({ offset: true, message: "Invalid date/time" });
// Not .int(): Zod's integer check stops all later checks (even `when` ones), which hid the event's time-order
// errors behind a decimal like "1.5". A refine reports the same message and lets the rest still run.
const wholeNumber = (n: number) => Number.isInteger(n);
export const eventSchema = z
  .object({
    name: z.string().trim().min(3, "Enter an event name (at least 3 characters)").max(160, "Event name is too long (max 160 characters)"),
    description: z.string().trim().max(4000, "Description is too long (max 4000 characters)").default(""),
    venue: z.string().trim().min(2, "Enter a venue").max(200, "Venue is too long (max 200 characters)"),
    organizer: z.string().trim().max(160, "Organizer is too long (max 160 characters)").default(""),
    timezone: z.string().refine((tz) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Invalid time zone"),
    // Not asked for any more: derived from the attendance windows below (the columns stay for status and sorting).
    startsAt: z.string().nullish(),
    endsAt: z.string().nullish(),
    registrationOpensAt: dt,
    registrationClosesAt: dt,
    timeInOpensAt: dt,
    timeInClosesAt: dt,
    timeOutOpensAt: dt.nullable().default(null),
    timeOutClosesAt: dt.nullable().default(null),
    timeInQrTtlMinutes: z.coerce
      .number({ message: "Enter a number of minutes" })
      .refine(wholeNumber, "Use a whole number")
      .min(1, "Must be at least 1 minute")
      .max(1440, "Must be at most 1440 minutes (24 hours)"),
    timeOutQrTtlMinutes: z.coerce
      .number({ message: "Enter a number of minutes" })
      .refine(wholeNumber, "Use a whole number")
      .min(1, "Must be at least 1 minute")
      .max(1440, "Must be at most 1440 minutes (24 hours)"),
    capacity: z.coerce
      .number({ message: "Enter a capacity" })
      .refine(wholeNumber, "Use a whole number")
      .min(1, "Capacity must be at least 1")
      .max(100000, "Capacity cannot exceed 100,000"),
    // Fixed: every event records time in and time out, and both are needed for complete attendance.
    allowTimeIn: z.boolean().optional().transform(() => true as const),
    allowTimeOut: z.boolean().optional().transform(() => true as const),
    requireTimeOut: z.boolean().optional().transform(() => true as const),
    // No longer editable: every event uses the standard 10-digit student ID.
    studentIdPattern: z.string().optional().transform(() => STUDENT_ID_PATTERN),
    studentIdHint: z.string().max(120, "Hint is too long (max 120 characters)").default(STUDENT_ID_HINT),
    requiredFields: requiredFieldsSchema.prefault(DEFAULT_REQUIRED_FIELDS),
    status: z.enum(["draft", "published", "cancelled"]),
  })
  // Runs even when other fields are invalid (`when` below), so every error shows at once instead of the
  // time-order ones appearing only after the rest are fixed. A pair is compared only when both are valid.
  .superRefine((e, ctx) => {
    const t = (s: unknown) => (dt.safeParse(s).success ? new Date(s as string).getTime() : NaN);
    // False when either time is missing or invalid (NaN never compares).
    const notAfter = (later: unknown, earlier: unknown) => t(later) <= t(earlier);
    if (notAfter(e.registrationClosesAt, e.registrationOpensAt))
      ctx.addIssue({ code: "custom", path: ["registrationClosesAt"], message: "Must be after registration opens" });
    if (notAfter(e.timeInClosesAt, e.timeInOpensAt))
      ctx.addIssue({ code: "custom", path: ["timeInClosesAt"], message: "Must be after time-in opens" });
    if (notAfter(e.timeOutClosesAt, e.timeOutOpensAt))
      ctx.addIssue({ code: "custom", path: ["timeOutClosesAt"], message: "Must be after time-out opens" });
    if (e.timeOutOpensAt && !e.timeOutClosesAt)
      ctx.addIssue({ code: "custom", path: ["timeOutClosesAt"], message: "Select a time-out closing time" });
    if (!e.timeOutOpensAt && e.timeOutClosesAt)
      ctx.addIssue({ code: "custom", path: ["timeOutOpensAt"], message: "Select a time-out opening time" });
    // The derived event end (time-out close) must come after its start (time-in open): events_time_order.
    if (notAfter(e.timeOutClosesAt, e.timeInOpensAt))
      ctx.addIssue({ code: "custom", path: ["timeOutClosesAt"], message: "Must be after time-in opens" });
  }, { when: () => true })
  // The event runs from when time-in opens until the last attendance window closes.
  .transform((e) => ({ ...e, startsAt: e.timeInOpensAt, endsAt: e.timeOutClosesAt ?? e.timeInClosesAt }));
export type EventInput = z.input<typeof eventSchema>;
export type EventParsed = z.output<typeof eventSchema>;

/** Staff username + password sign-in validation. */
export const signInSchema = z.object({
  username: z
    .string()
    .transform(normalizeUsername)
    .pipe(
      z
        .string()
        .min(1, "Enter your username.")
        .max(32, "Username is too long.")
        .regex(USERNAME_REGEX, "Use letters, numbers, dots, hyphens or underscores."),
    ),
  password: z.string().min(1, "Enter your password.").max(72, "Password is too long."),
});
export type SignInInput = z.input<typeof signInSchema>;

export function normalizeReferenceCode(input: string): string {
  let clean = input.trim().toUpperCase().replace(/\s+/g, "-");
  if (!clean.startsWith("SA-") && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(clean)) {
    clean = `SA-${clean}`;
  }
  return clean;
}

/** Claiming an existing registration from the student dashboard: proves it with its reference code. */
export const claimRegistrationSchema = z.object({
  studentId: z
    .string()
    .transform(normalizeStudentId)
    .pipe(z.string().regex(/^[0-9A-Z-]{4,32}$/, "Enter the student ID you registered with")),
  referenceCode: z
    .string()
    .transform(normalizeReferenceCode)
    .pipe(z.string().regex(/^SA-[A-Z0-9]{4}-[A-Z0-9]{4}$/, "Reference codes look like SA-XXXX-XXXX")),
});
export type ClaimRegistrationInput = z.input<typeof claimRegistrationSchema>;

/** 10-digit student ID, e.g. 2020001234. Spaces and dashes are ignored. */
export const STUDENT_ID_EXAMPLE = "2020001234";
export const studentIdField = z
  .string()
  .transform((s) => s.normalize("NFKC").replace(/[\s-]+/g, ""))
  .pipe(
    z
      .string()
      .min(1, "Enter your student ID")
      .regex(/^\d+$/, `Use digits only, e.g. ${STUDENT_ID_EXAMPLE}`)
      .length(10, `Student ID must be 10 digits, e.g. ${STUDENT_ID_EXAMPLE}`),
  );

export const fullNameField = z
  .string()
  .transform(normalizeName)
  .pipe(
    z
      .string()
      .min(3, "Enter your full name")
      .max(120, "Name is too long")
      .regex(/\S\s+\S/, "Enter your first and last name")
      .regex(/^[\p{L}][\p{L}\s.'’-]*$/u, "Use letters, spaces, periods, hyphens and apostrophes only"),
  );

/** The Google account's name, normalized, if it is usable as a full name (else the student types it once). */
export function verifiedGoogleName(displayName: string | null | undefined): string | null {
  const r = fullNameField.safeParse(displayName ?? "");
  return r.success ? r.data : null;
}

/** Fields of the event-independent student profile (refined per use below). Accounts come from Google. */
const studentProfileFields = z.object({
  fullName: fullNameField,
  studentId: studentIdField,
  department: departmentField,
  section: sectionField,
  yearLevel: derivedYearLevelField,
  consent: z.literal(true, { message: "You must agree to the data privacy notice" }),
});

/**
 * Student details collected once, right after the first Google sign-in (the account itself comes from Google).
 * `sections`: the ones students may pick (activeSections).
 */
export const buildStudentDetailsSchema = (sections: SectionCatalog) =>
  studentProfileFields.superRefine(checkSectionForDepartment(sections)).transform(deriveYearLevel(sections));
export type StudentDetailsInput = z.input<ReturnType<typeof buildStudentDetailsSchema>>;
export type StudentDetails = z.output<ReturnType<typeof buildStudentDetailsSchema>>;

/** What a student may change later: name and student ID are locked once registration is complete. */
export const buildStudentProfileUpdateSchema = (sections: SectionCatalog) =>
  studentProfileFields
    .pick({ department: true, section: true, yearLevel: true })
    .superRefine(checkSectionForDepartment(sections))
    .transform(deriveYearLevel(sections));
export type StudentProfileUpdate = z.output<ReturnType<typeof buildStudentProfileUpdateSchema>>;

/** Admin → Sections: add a section, or rename it / move it to another year level. */
export const sectionInputSchema = z.object({
  department: z.enum(DEPARTMENTS, { message: "Select a college" }),
  yearLevel: z.enum(YEAR_LEVELS, { message: "Select a year level" }),
  code: z
    .string()
    .transform(normalizeSection)
    .pipe(
      z
        .string()
        .min(1, "Enter a section name")
        .max(40, "Section name is too long (max 40 characters)")
        .regex(/^[A-Z0-9][A-Z0-9 .\-/]*$/, "Use letters, numbers, spaces, dots, dashes or slashes, e.g. BSN-1H"),
    ),
});
export type SectionInput = z.input<typeof sectionInputSchema>;
