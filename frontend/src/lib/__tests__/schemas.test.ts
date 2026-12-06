import { describe, it, expect } from "vitest";
import {
  buildRegistrationSchema,
  claimRegistrationSchema,
  currentDepartmentAndSection,
  DEPARTMENTS,
  departmentOfSection,
  normalizeDepartment,
  resolveLegacyDepartment,
  SECTION_GROUPS_BY_DEPARTMENT,
  sectionsOf,
  yearLevelFromSection,
  correctionSchema,
  lookupSchema,
  signInSchema,
} from "@/lib/schemas";

const rules = {
  studentIdPattern: "^[0-9]{10}$",
  studentIdHint: "Format: 2020001234",
  requiredFields: { department: true, year_level: true, email: false },
};

const schema = buildRegistrationSchema(rules);
const validReg = {
  eventId: "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c",
  fullName: "Juan Dela Cruz",
  studentId: "2020001234",
  section: "BSN-3A",
  department: "College of Nursing",
  consent: true,
};

describe("Registration schema", () => {
  const valid = {
    eventId: "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c",
    fullName: "Juan Dela Cruz",
    studentId: "2020001234",
    section: "BSN-3A",
    department: "College of Nursing",
    consent: true,
  };

  it("accepts a valid registration", () => {
    expect(schema.safeParse(valid).success).toBe(true);
  });

  it("rejects invalid student ID format", () => {
    const r = schema.safeParse({ ...valid, studentId: "INVALID" });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/studentId/);
  });

  it("requires full name at least 2 words", () => {
    const r = schema.safeParse({ ...valid, fullName: "Juan" });
    expect(r.success).toBe(false);
  });

  it("requires department when required_fields.department is true", () => {
    const r = schema.safeParse({ ...valid, department: "" });
    expect(r.success).toBe(false);
  });

  it("requires consent", () => {
    const r = schema.safeParse({ ...valid, consent: false });
    expect(r.success).toBe(false);
  });

  it("validates university student email when email is provided", () => {
    expect(schema.safeParse({ ...valid, email: "jdelacruz.student@ua.edu.ph" }).success).toBe(true);
    expect(schema.safeParse({ ...valid, email: "jdelacruz@gmail.com" }).success).toBe(false);
    expect(schema.safeParse({ ...valid, email: "jdelacruz@ua.edu.ph" }).success).toBe(false);
  });

  it("enforces university email when email is required by event rules", () => {
    const emailRequiredSchema = buildRegistrationSchema({
      ...rules,
      requiredFields: { ...rules.requiredFields, email: true },
    });
    expect(emailRequiredSchema.safeParse({ ...valid, email: "jdelacruz.student@ua.edu.ph" }).success).toBe(true);
    expect(emailRequiredSchema.safeParse({ ...valid, email: "" }).success).toBe(false);
    expect(emailRequiredSchema.safeParse({ ...valid, email: "other@nursing.edu.ph" }).success).toBe(false);
  });
});

const NURSING = {
  "1st Year": ["BSN-1A", "BSN-1B", "BSN-1C", "BSN-1D", "BSN-1E", "BSN-1F", "BSN-1G"],
  "2nd Year": ["BSN-2A", "BSN-2B", "BSN-2C", "BSN-2D", "BSN-2E", "BSN-2F"],
  "3rd Year": ["BSN-3A", "BSN-3B", "BSN-3C", "BSN-3D"],
  "4th Year": ["BSN-4A", "BSN-4B", "BSN-4C", "BSN-4D"],
} as const;
const PHARMACY = { "1st Year": ["PHARMA-1A"], "2nd Year": ["PHARMA-2A"], "3rd Year": ["PHARMA-3A"], "4th Year": ["PHARMA-4A"] } as const;
const every = (dept: string, byYear: Record<string, readonly string[]>) =>
  Object.entries(byYear).flatMap(([year, sections]) => sections.map((section) => [dept, section, year] as const));
const ALL_SECTIONS = [...every("College of Nursing", NURSING), ...every("College of Pharmacy", PHARMACY)];

describe("College / department and section mapping", () => {
  it("offers exactly the two colleges", () => {
    expect(DEPARTMENTS).toEqual(["College of Nursing", "College of Pharmacy"]);
  });

  it("groups Nursing by year (NURSING · BSN-1 to BSN-4) and Pharmacy as one PHARMACY group", () => {
    expect(SECTION_GROUPS_BY_DEPARTMENT["College of Nursing"].map((g) => g.label)).toEqual(["NURSING · BSN-1", "NURSING · BSN-2", "NURSING · BSN-3", "NURSING · BSN-4"]);
    for (const [i, g] of SECTION_GROUPS_BY_DEPARTMENT["College of Nursing"].entries()) {
      expect(g.sections.every((s) => s.startsWith(`BSN-${i + 1}`))).toBe(true);
    }
    expect(SECTION_GROUPS_BY_DEPARTMENT["College of Pharmacy"]).toEqual([{ label: "PHARMACY", sections: ["PHARMA-1A", "PHARMA-2A", "PHARMA-3A", "PHARMA-4A"] }]);
    expect(sectionsOf("College of Nursing")).toEqual(Object.values(NURSING).flat());
    expect(sectionsOf("College of Pharmacy")).toEqual(Object.values(PHARMACY).flat());
    expect(sectionsOf("")).toEqual([]);
  });

  it.each(ALL_SECTIONS)("%s offers %s, which is %s", (dept, section, year) => {
    expect(departmentOfSection(section)).toBe(dept);
    expect(yearLevelFromSection(section)).toBe(year);
    const r = schema.safeParse({ ...validReg, department: dept, section });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ department: dept, section, yearLevel: year });
  });

  it.each([
    ["College of Nursing", "PHARMA-1A"],
    ["College of Pharmacy", "BSN-1A"],
    ["College of Pharmacy", "PHARMA-1B"],
    ["College of Nursing", "BSN-1H"],
    ["College of Nursing", "BSN-5A"],
  ])("rejects %s with section %s", (department, section) => {
    const r = schema.safeParse({ ...validReg, department, section });
    expect(r.success).toBe(false);
    expect(r.error?.flatten().fieldErrors.section?.[0]).toMatch(/section/);
  });

  it("derives the year level from the section, ignoring any submitted one", () => {
    expect(schema.safeParse({ ...validReg, section: "BSN-4B", yearLevel: "1st Year" }).data?.yearLevel).toBe("4th Year");
    expect(yearLevelFromSection("BSCS 3-A")).toBeNull();
  });

  it("matches a college case-insensitively, without rewriting it to the combined name", () => {
    expect(normalizeDepartment("  college of   nursing ")).toBe("College of Nursing");
    expect(normalizeDepartment("College of Pharmacy")).toBe("College of Pharmacy");
    expect(normalizeDepartment("College of Nursing and Pharmacy")).toBe("College of Nursing and Pharmacy");
  });

  it("rejects the legacy combined college and an empty one when required", () => {
    for (const department of ["College of Nursing and Pharmacy", ""]) {
      const r = schema.safeParse({ ...validReg, department });
      expect(r.error?.flatten().fieldErrors.department?.[0]).toBe("Select your college or department");
    }
  });

  it("asks for a section when none is chosen", () => {
    expect(schema.safeParse({ ...validReg, section: "" }).error?.flatten().fieldErrors.section?.[0]).toBe("Select your year level & section");
  });

  it("infers the college from the section when the event does not require it", () => {
    const optional = buildRegistrationSchema({ ...rules, requiredFields: { ...rules.requiredFields, department: false } });
    expect(optional.safeParse({ ...validReg, department: "", section: "PHARMA-2A" }).data).toMatchObject({ department: "College of Pharmacy", yearLevel: "2nd Year" });
    expect(optional.safeParse({ ...validReg, department: "", section: "BSCS 3-A" }).success).toBe(false);
  });

  it("resolves the legacy combined college from the section before validation (server side)", () => {
    expect(resolveLegacyDepartment({ department: "College of Nursing and Pharmacy", section: "bsn-2b" })).toEqual({ department: "College of Nursing", section: "bsn-2b" });
    expect(resolveLegacyDepartment({ department: "  college of nursing  and pharmacy ", section: "PHARMA-3A" })).toMatchObject({ department: "College of Pharmacy" });
    // Unknown section: blank, so the (strict) schema asks the student to pick instead of storing the legacy value.
    expect(resolveLegacyDepartment({ department: "College of Nursing and Pharmacy", section: "BSCS 3-A" })).toMatchObject({ department: "" });
    // Anything else passes through untouched (same object).
    const current = { department: "College of Pharmacy", section: "BSN-1A" };
    expect(resolveLegacyDepartment(current)).toBe(current);
    expect(resolveLegacyDepartment(null)).toBeNull();
    // End to end with the registration schema: legacy in, a real college out.
    expect(schema.safeParse(resolveLegacyDepartment({ ...validReg, department: "College of Nursing and Pharmacy", section: "PHARMA-2A" })).data).toMatchObject({ department: "College of Pharmacy" });
  });

  it("drops legacy saved values when prefilling a form", () => {
    expect(currentDepartmentAndSection("College of Nursing and Pharmacy", "BSN-1A")).toEqual({ department: "", section: "" });
    expect(currentDepartmentAndSection("College of Nursing", "BSN 2-B")).toEqual({ department: "College of Nursing", section: "" });
    expect(currentDepartmentAndSection("college of pharmacy", "pharma-3a")).toEqual({ department: "College of Pharmacy", section: "PHARMA-3A" });
  });
});

describe("Sign-in schema", () => {
  it("accepts a username and password, normalizing the username", () => {
    const r = signInSchema.safeParse({ username: "  Admin ", password: "secret" });
    expect(r.success).toBe(true);
    expect(r.data?.username).toBe("admin");
  });

  it("rejects an empty or malformed username and an empty password", () => {
    expect(signInSchema.safeParse({ username: "", password: "secret" }).error?.flatten().fieldErrors.username?.[0]).toBe("Enter your username.");
    expect(signInSchema.safeParse({ username: "admin@ua.edu.ph", password: "secret" }).error?.flatten().fieldErrors.username?.[0]).toMatch(
      /letters, numbers/,
    );
    expect(signInSchema.safeParse({ username: "admin", password: "" }).error?.flatten().fieldErrors.password?.[0]).toBe("Enter your password.");
  });
});

describe("Claim, lookup, and correction schemas", () => {
  it("validates claimRegistrationSchema", () => {
    const ok = claimRegistrationSchema.safeParse({ studentId: " 2020 001234 ", referenceCode: "sa-abcd-1234" });
    expect(ok.success).toBe(true);
    expect(ok.data).toEqual({ studentId: "2020001234", referenceCode: "SA-ABCD-1234" });
    expect(claimRegistrationSchema.safeParse({ studentId: "", referenceCode: "bad" }).success).toBe(false);
  });

  it("validates lookupSchema", () => {
    expect(
      lookupSchema.safeParse({ eventId: "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c", query: "2020001234" }).success,
    ).toBe(true);
    expect(lookupSchema.safeParse({ eventId: "bad-uuid", query: "ab" }).success).toBe(false);
  });

  it("prevents timeOut earlier than timeIn in correctionSchema", () => {
    const base = {
      registrationId: "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c",
      reason: "Corrected manual scan timestamp",
    };
    expect(
      correctionSchema.safeParse({
        ...base,
        timeIn: "2026-10-20T09:00:00Z",
        timeOut: "2026-10-20T08:00:00Z",
      }).success,
    ).toBe(false);
    expect(
      correctionSchema.safeParse({
        ...base,
        timeIn: "2026-10-20T08:00:00Z",
        timeOut: "2026-10-20T09:00:00Z",
      }).success,
    ).toBe(true);
  });
});
