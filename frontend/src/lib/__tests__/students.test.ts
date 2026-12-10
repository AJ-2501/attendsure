import { describe, it, expect } from "vitest";
import { buildRegistrationSchema, claimRegistrationSchema, DEFAULT_SECTIONS } from "@/lib/schemas";
import { formatTimeRange, registrationPhase } from "@/lib/time";

const tenDigit = buildRegistrationSchema({
  studentIdPattern: "^[0-9]{10}$",
  studentIdHint: "Format: 2020001234",
  requiredFields: { department: false, year_level: false, email: false },
}, DEFAULT_SECTIONS);
const base = {
  eventId: "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c",
  fullName: "Maria Clara Santos",
  section: "BSN-2B",
  consent: true,
};

describe("10-digit student ID format", () => {
  it("accepts 2020001234", () => {
    expect(tenDigit.safeParse({ ...base, studentId: "2020001234" }).success).toBe(true);
  });
  it("tolerates surrounding spaces", () => {
    expect(tenDigit.safeParse({ ...base, studentId: " 2021 001955 " }).success).toBe(true);
  });
  it.each(["2021-00195", "2021-001955", "202100195", "20200012345", "20210O1955"])("rejects %s", (id) => {
    const r = tenDigit.safeParse({ ...base, studentId: id });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/2020001234/);
  });
});

describe("Claim registration schema", () => {
  const valid = { studentId: "2020001234", referenceCode: "sa-k7qm-4xpd" };

  it("normalizes the reference code", () => {
    const r = claimRegistrationSchema.safeParse({ ...valid, referenceCode: " k7qm 4xpd " });
    expect(r.success).toBe(true);
    expect(r.data?.referenceCode).toBe("SA-K7QM-4XPD");
  });
  it.each([
    ["bad reference code", { referenceCode: "SA-123" }],
    ["empty student ID", { studentId: "" }],
  ])("rejects %s", (_label, patch) => {
    expect(claimRegistrationSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
});

describe("time helpers", () => {
  const tz = "Asia/Manila";
  it("formats a same-day range as times only", () => {
    expect(formatTimeRange("2026-11-08T00:00:00Z", "2026-11-08T04:00:00Z", tz)).toMatch(/^8:00\s?AM – 12:00\s?PM$/);
  });
  it("includes dates when a range spans days", () => {
    expect(formatTimeRange("2026-10-10T13:08:00Z", "2026-10-20T13:08:00Z", tz)).toMatch(/Oct 10.*Oct 20/);
  });
  it("reports the registration window phase", () => {
    const e = { registration_opens_at: "2026-10-01T00:00:00Z", registration_closes_at: "2026-10-10T00:00:00Z" };
    expect(registrationPhase(e, new Date("2026-09-30T00:00:00Z"))).toBe("before");
    expect(registrationPhase(e, new Date("2026-10-05T00:00:00Z"))).toBe("open");
    expect(registrationPhase(e, new Date("2026-10-10T00:00:00Z"))).toBe("after");
  });
});

describe("Student details (onboarding after Google sign-in)", () => {
  const valid = {
    fullName: "maria  clara santos",
    studentId: "2020001234",
    section: "bsn-1a",
    department: "College of Nursing",
    consent: true,
  };

  it("accepts e.g. 2020001234 and normalizes name and section", async () => {
    const { buildStudentDetailsSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentDetailsSchema = buildStudentDetailsSchema(DEFAULT_SECTIONS);
    const r = studentDetailsSchema.safeParse(valid);
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ fullName: "Maria Clara Santos", section: "BSN-1A", yearLevel: "1st Year", studentId: "2020001234" });
  });

  it.each([["2020-001234"], [" 2020 001234 "]])("accepts %s by ignoring spaces and dashes", async (id) => {
    const { buildStudentDetailsSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentDetailsSchema = buildStudentDetailsSchema(DEFAULT_SECTIONS);
    expect(studentDetailsSchema.safeParse({ ...valid, studentId: id }).data?.studentId).toBe("2020001234");
  });

  it.each([
    ["too short", "202000123", /10 digits/],
    ["too long", "20200012345", /10 digits/],
    ["letters", "2020OO1234", /digits only/],
    ["empty", "", /Enter your student ID/],
  ])("rejects a student ID that is %s with a helpful message", async (_l, id, msg) => {
    const { buildStudentDetailsSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentDetailsSchema = buildStudentDetailsSchema(DEFAULT_SECTIONS);
    const r = studentDetailsSchema.safeParse({ ...valid, studentId: id });
    expect(r.success).toBe(false);
    expect(r.error?.flatten().fieldErrors.studentId?.[0]).toMatch(msg);
  });

  it.each([
    ["College of Nursing", "BSN-1G", "1st Year"],
    ["College of Nursing", "BSN-2F", "2nd Year"],
    ["College of Nursing", "BSN-3D", "3rd Year"],
    ["College of Nursing", "BSN-4D", "4th Year"],
    ["College of Pharmacy", "PHARMA-1A", "1st Year"],
    ["College of Pharmacy", "PHARMA-2A", "2nd Year"],
    ["College of Pharmacy", "PHARMA-3A", "3rd Year"],
    ["College of Pharmacy", "PHARMA-4A", "4th Year"],
  ])("derives the year level for %s %s (%s)", async (department, section, year) => {
    const { buildStudentDetailsSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentDetailsSchema = buildStudentDetailsSchema(DEFAULT_SECTIONS);
    const r = studentDetailsSchema.safeParse({ fullName: valid.fullName, studentId: valid.studentId, consent: true, department, section });
    expect(r.data).toMatchObject({ department, section, yearLevel: year });
  });

  it("rejects a section from the other college", async () => {
    const { buildStudentDetailsSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentDetailsSchema = buildStudentDetailsSchema(DEFAULT_SECTIONS);
    expect(studentDetailsSchema.safeParse({ ...valid, department: "College of Pharmacy", section: "BSN-1A" }).error?.flatten().fieldErrors.section?.[0]).toMatch(
      /College of Pharmacy section/,
    );
    expect(studentDetailsSchema.safeParse({ ...valid, department: "College of Nursing", section: "PHARMA-1A" }).success).toBe(false);
  });

  it("requires a college, a section, consent and a first + last name", async () => {
    const { buildStudentDetailsSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentDetailsSchema = buildStudentDetailsSchema(DEFAULT_SECTIONS);
    const r = studentDetailsSchema.safeParse({ ...valid, department: "", section: "", consent: false, fullName: "Maria" });
    const f = r.error?.flatten().fieldErrors ?? {};
    expect(Object.keys(f).sort()).toEqual(["consent", "department", "fullName", "section"]);
  });

  it("limits profile updates to college and section, deriving the year level", async () => {
    const { buildStudentProfileUpdateSchema, DEFAULT_SECTIONS } = await import("@/lib/schemas");
    const studentProfileUpdateSchema = buildStudentProfileUpdateSchema(DEFAULT_SECTIONS);
    expect(studentProfileUpdateSchema.parse({ department: "College of Pharmacy", section: "PHARMA-3A", yearLevel: "1st Year" })).toEqual({
      department: "College of Pharmacy",
      section: "PHARMA-3A",
      yearLevel: "3rd Year",
    });
    expect(studentProfileUpdateSchema.safeParse({ department: "College of Nursing and Pharmacy", section: "BSN-1A" }).success).toBe(false);
  });
});
