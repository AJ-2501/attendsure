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

/**
 * Sections each college offers, grouped as shown (bold headings) in the section dropdowns:
 * Nursing by year ("NURSING · BSN-1" … "BSN-4"), Pharmacy as one "PHARMACY" group.
 * The year level is not stored per group (PHARMACY mixes years): it comes from the section itself.
 */
export const SECTION_GROUPS_BY_DEPARTMENT: Record<Department, readonly { label: string; sections: readonly string[] }[]> = {
  "College of Nursing": [
    { label: "NURSING · BSN-1", sections: ["BSN-1A", "BSN-1B", "BSN-1C", "BSN-1D", "BSN-1E", "BSN-1F", "BSN-1G"] },
    { label: "NURSING · BSN-2", sections: ["BSN-2A", "BSN-2B", "BSN-2C", "BSN-2D", "BSN-2E", "BSN-2F"] },
    { label: "NURSING · BSN-3", sections: ["BSN-3A", "BSN-3B", "BSN-3C", "BSN-3D"] },
    { label: "NURSING · BSN-4", sections: ["BSN-4A", "BSN-4B", "BSN-4C", "BSN-4D"] },
  ],
  "College of Pharmacy": [{ label: "PHARMACY", sections: ["PHARMA-1A", "PHARMA-2A", "PHARMA-3A", "PHARMA-4A"] }],
};

export const isDepartment = (v: string | null | undefined): v is Department => DEPARTMENTS.includes(v as Department);

/** Every section a college offers, in dropdown order. */
export function sectionsOf(department: string | null | undefined): readonly string[] {
  return isDepartment(department) ? SECTION_GROUPS_BY_DEPARTMENT[department].flatMap((g) => g.sections) : [];
}

/** The college a section belongs to, if it is a known section. */
export function departmentOfSection(section: string): Department | null {
  return DEPARTMENTS.find((d) => sectionsOf(d).includes(section)) ?? null;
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
export function resolveLegacyDepartment<T>(raw: T): T {
  if (!raw || typeof raw !== "object") return raw;
  const r = raw as { department?: unknown; section?: unknown };
  if (!isLegacyDepartment(r.department)) return raw;
  const section = typeof r.section === "string" ? normalizeSection(r.section) : "";
  return { ...raw, department: departmentOfSection(section) ?? "" };
}

/** "BSN-2B" → "2nd Year", "PHARMA-4A" → "4th Year"; null for anything that isn't a known section. */
export function yearLevelFromSection(section: string): YearLevel | null {
  if (!departmentOfSection(section)) return null;
  const year = Number(section.match(/-(\d)[A-Z]$/)?.[1]);
  return YEAR_LEVELS[year - 1] ?? null;
}

/**
 * For prefilling a form from saved data: keep the college and section only if they are still valid
 * (legacy values such as "College of Nursing and Pharmacy" or a free-typed section come back empty).
 */
export function currentDepartmentAndSection(department: string | null | undefined, section: string | null | undefined) {
  const d = normalizeDepartment(department ?? "");
  const dept = isDepartment(d) ? d : "";
  const sec = normalizeSection(section ?? "");
  return { department: dept, section: dept && sectionsOf(dept).includes(sec) ? sec : "" };
}

const DEPARTMENT_REQUIRED = "Select your college or department";
const SECTION_REQUIRED = "Select your year level & section";

const departmentField = z.string().transform(normalizeDepartment).pipe(z.enum(DEPARTMENTS, { message: DEPARTMENT_REQUIRED }));
const sectionField = z.string().transform(normalizeSection).pipe(z.string().min(1, SECTION_REQUIRED).max(40));
/** Ignored on input: the year level always comes from the chosen section. */
const derivedYearLevelField = z.string().optional();

/** Cross-field rule: the section must be one the chosen college offers. Without a college, any known section. */
function checkSectionForDepartment(v: { department?: string; section: string }, ctx: z.RefinementCtx) {
  if (!v.section) return;
  if (v.department && isDepartment(v.department)) {
    if (!sectionsOf(v.department).includes(v.section)) {
      ctx.addIssue({ code: "custom", path: ["section"], message: `Pick a ${v.department} section from the list` });
    }
  } else if (!departmentOfSection(v.section)) {
    ctx.addIssue({ code: "custom", path: ["section"], message: SECTION_REQUIRED });
  }
}

/** Fill the year level from the (already validated) section. */
function deriveYearLevel<T extends { section: string }>(v: T): Omit<T, "yearLevel"> & { yearLevel: YearLevel } {
  return { ...v, yearLevel: yearLevelFromSection(v.section) as YearLevel };
}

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

export function buildRegistrationSchema(rules: RegistrationRules) {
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
      checkSectionForDepartment(v, ctx);
      if (rules.emailDomain && v.email && !v.email.endsWith(`@${rules.emailDomain}`)) {
        ctx.addIssue({ code: "custom", path: ["email"], message: `Use your @${rules.emailDomain} school email` });
      }
    })
    // Walk-in forms may leave the college blank when it isn't required: it follows from the section.
    .transform((v) => deriveYearLevel({ ...v, department: v.department || departmentOfSection(v.section) || "" }));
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

/** Who is at the keyboard (admin accounts may be shared): recorded with every decrypting export. */
export const decryptedByField = z
  .string()
  .trim()
  .min(2, "Enter your full name")
  .max(80, "Name is too long (max 80 characters)")
  .regex(/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u, "Use letters, spaces, periods, apostrophes or hyphens only")
  .transform((s) => s.replace(/\s+/g, " "));

export const auditReasonField = z.string().trim().min(5, "Provide a reason (min 5 characters)").max(500, "Reason is too long (max 500 characters)");

// exportCsvSchema lives in participant-filters.ts: it normalizes the Participants filters, which build on this file.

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
      .int("Use a whole number")
      .min(1, "Must be at least 1 minute")
      .max(1440, "Must be at most 1440 minutes (24 hours)"),
    timeOutQrTtlMinutes: z.coerce
      .number({ message: "Enter a number of minutes" })
      .int("Use a whole number")
      .min(1, "Must be at least 1 minute")
      .max(1440, "Must be at most 1440 minutes (24 hours)"),
    capacity: z.coerce
      .number({ message: "Enter a capacity" })
      .int("Use a whole number")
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
  .superRefine((e, ctx) => {
    const t = (s: string) => new Date(s).getTime();
    if (t(e.registrationClosesAt) <= t(e.registrationOpensAt))
      ctx.addIssue({ code: "custom", path: ["registrationClosesAt"], message: "Must be after registration opens" });
    if (t(e.timeInClosesAt) <= t(e.timeInOpensAt))
      ctx.addIssue({ code: "custom", path: ["timeInClosesAt"], message: "Must be after time-in opens" });
    if (e.timeOutOpensAt && e.timeOutClosesAt && t(e.timeOutClosesAt) <= t(e.timeOutOpensAt))
      ctx.addIssue({ code: "custom", path: ["timeOutClosesAt"], message: "Must be after time-out opens" });
    if (e.timeOutOpensAt && !e.timeOutClosesAt)
      ctx.addIssue({ code: "custom", path: ["timeOutClosesAt"], message: "Select a time-out closing time" });
    if (!e.timeOutOpensAt && e.timeOutClosesAt)
      ctx.addIssue({ code: "custom", path: ["timeOutOpensAt"], message: "Select a time-out opening time" });
    // The derived event end (time-out close) must come after its start (time-in open): events_time_order.
    if (e.timeOutClosesAt && t(e.timeOutClosesAt) <= t(e.timeInOpensAt))
      ctx.addIssue({ code: "custom", path: ["timeOutClosesAt"], message: "Must be after time-in opens" });
  })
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

/** Student account creation: proves ownership with a reference code from one of their registrations. */
export const studentSignupSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Enter a valid email address")
    .regex(STUDENT_EMAIL_REGEX, `Use your university email (e.g. ${STUDENT_EMAIL_EXAMPLE})`)
    .max(254),
  password: z
    .string()
    .min(8, "Use at least 8 characters")
    .max(72, "Use at most 72 characters")
    .regex(/[A-Za-z]/, "Include at least one letter")
    .regex(/[0-9]/, "Include at least one number"),
  studentId: z
    .string()
    .transform(normalizeStudentId)
    .pipe(z.string().regex(/^[0-9A-Z-]{4,32}$/, "Enter the student ID you registered with")),
  referenceCode: z
    .string()
    .transform(normalizeReferenceCode)
    .pipe(z.string().regex(/^SA-[A-Z0-9]{4}-[A-Z0-9]{4}$/, "Reference codes look like SA-XXXX-XXXX")),
});
export type StudentSignupInput = z.input<typeof studentSignupSchema>;

/** Claiming an existing registration from the student dashboard. */
export const claimRegistrationSchema = studentSignupSchema.pick({ studentId: true, referenceCode: true });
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

/** Fields of the event-independent student profile (refined per use below). */
const studentProfileFields = z.object({
  fullName: fullNameField,
  studentId: studentIdField,
  department: departmentField,
  section: sectionField,
  yearLevel: derivedYearLevelField,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Enter a valid email address")
    .regex(STUDENT_EMAIL_REGEX, `Use your university email (e.g. ${STUDENT_EMAIL_EXAMPLE})`)
    .max(254),
  password: z
    .string()
    .min(8, "Use at least 8 characters")
    .max(72, "Use at most 72 characters")
    .regex(/[A-Za-z]/, "Include at least one letter")
    .regex(/[0-9]/, "Include at least one number"),
  consent: z.literal(true, { message: "You must agree to the data privacy notice" }),
});

/** One-time student sign-up: personal details + credentials, independent of any event. */
export const studentProfileSchema = studentProfileFields.superRefine(checkSectionForDepartment).transform(deriveYearLevel);
export type StudentProfileInput = z.input<typeof studentProfileSchema>;

/** Student details collected once, right after the first Google sign-in (the account itself comes from Google). */
export const studentDetailsSchema = studentProfileFields
  .omit({ email: true, password: true })
  .superRefine(checkSectionForDepartment)
  .transform(deriveYearLevel);
export type StudentDetailsInput = z.input<typeof studentDetailsSchema>;
export type StudentDetails = z.output<typeof studentDetailsSchema>;

/** What a student may change later: name and student ID are locked once registration is complete. */
export const studentProfileUpdateSchema = studentProfileFields
  .pick({ department: true, section: true, yearLevel: true })
  .superRefine(checkSectionForDepartment)
  .transform(deriveYearLevel);
export type StudentProfileUpdate = z.output<typeof studentProfileUpdateSchema>;
