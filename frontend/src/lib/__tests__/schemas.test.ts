import { describe, it, expect } from "vitest";
import {
  buildRegistrationSchema,
  claimRegistrationSchema,
  currentDepartmentAndSection,
  DEPARTMENTS,
  departmentOfSection,
  normalizeDepartment,
  DEFAULT_SECTIONS as S,
  resolveLegacyDepartment,
  sectionGroupsFor,
  sectionInputSchema,
  suggestSectionCode,
  swapSectionPrefix,
  sectionsOf,
  activeSections,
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

const schema = buildRegistrationSchema(rules, S);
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
    const emailRequiredSchema = buildRegistrationSchema(
      {
        ...rules,
        requiredFields: { ...rules.requiredFields, email: true },
      },
      S,
    );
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

  it("groups each college's default sections by year level", () => {
    expect(sectionGroupsFor(S, "College of Nursing")).toEqual(Object.entries(NURSING).map(([year, sections]) => ({ label: `Nursing · ${year}`, sections })));
    expect(sectionGroupsFor(S, "College of Pharmacy")).toEqual(Object.entries(PHARMACY).map(([year, sections]) => ({ label: `Pharmacy · ${year}`, sections })));
    expect(sectionsOf(S, "College of Nursing")).toEqual(Object.values(NURSING).flat());
    expect(sectionsOf(S, "College of Pharmacy")).toEqual(Object.values(PHARMACY).flat());
    expect(sectionsOf(S, "")).toEqual([]);
  });

  it.each(ALL_SECTIONS)("%s offers %s, which is %s", (dept, section, year) => {
    expect(departmentOfSection(S, section)).toBe(dept);
    expect(yearLevelFromSection(S, section)).toBe(year);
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
    expect(yearLevelFromSection(S, "BSCS 3-A")).toBeNull();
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
    const optional = buildRegistrationSchema({ ...rules, requiredFields: { ...rules.requiredFields, department: false } }, S);
    expect(optional.safeParse({ ...validReg, department: "", section: "PHARMA-2A" }).data).toMatchObject({ department: "College of Pharmacy", yearLevel: "2nd Year" });
    expect(optional.safeParse({ ...validReg, department: "", section: "BSCS 3-A" }).success).toBe(false);
  });

  it("resolves the legacy combined college from the section before validation (server side)", () => {
    expect(resolveLegacyDepartment({ department: "College of Nursing and Pharmacy", section: "bsn-2b" }, S)).toEqual({ department: "College of Nursing", section: "bsn-2b" });
    expect(resolveLegacyDepartment({ department: "  college of nursing  and pharmacy ", section: "PHARMA-3A" }, S)).toMatchObject({ department: "College of Pharmacy" });
    // Unknown section: blank, so the (strict) schema asks the student to pick instead of storing the legacy value.
    expect(resolveLegacyDepartment({ department: "College of Nursing and Pharmacy", section: "BSCS 3-A" }, S)).toMatchObject({ department: "" });
    // Anything else passes through untouched (same object).
    const current = { department: "College of Pharmacy", section: "BSN-1A" };
    expect(resolveLegacyDepartment(current, S)).toBe(current);
    expect(resolveLegacyDepartment(null, S)).toBeNull();
    // End to end with the registration schema: legacy in, a real college out.
    expect(schema.safeParse(resolveLegacyDepartment({ ...validReg, department: "College of Nursing and Pharmacy", section: "PHARMA-2A" }, S)).data).toMatchObject({ department: "College of Pharmacy" });
  });

  it("drops legacy saved values when prefilling a form", () => {
    expect(currentDepartmentAndSection(S, "College of Nursing and Pharmacy", "BSN-1A")).toEqual({ department: "", section: "" });
    expect(currentDepartmentAndSection(S, "College of Nursing", "BSN 2-B")).toEqual({ department: "College of Nursing", section: "" });
    expect(currentDepartmentAndSection(S, "college of pharmacy", "pharma-3a")).toEqual({ department: "College of Pharmacy", section: "PHARMA-3A" });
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

describe("sections managed under Admin → Sections", () => {
  // BSN-1H and an irregular section added; BSN-4D hidden from students.
  const catalog = [
    ...S.map((s) => (s.code === "BSN-4D" ? { ...s, active: false } : s)),
    { code: "BSN-1H", department: "College of Nursing" as const, yearLevel: "1st Year" as const, active: true },
    { code: "NURSING IRREG", department: "College of Nursing" as const, yearLevel: "2nd Year" as const, active: true },
  ];

  it("accepts an added section and takes its stored year level, whatever its name", () => {
    const reg = buildRegistrationSchema(rules, activeSections(catalog));
    expect(reg.safeParse({ ...validReg, section: "bsn-1h" }).data).toMatchObject({ section: "BSN-1H", yearLevel: "1st Year" });
    expect(reg.safeParse({ ...validReg, section: "Nursing  irreg" }).data).toMatchObject({ section: "NURSING IRREG", yearLevel: "2nd Year" });
  });

  it("no longer lets students pick a hidden section, but still knows its college and year", () => {
    const reg = buildRegistrationSchema(rules, activeSections(catalog));
    expect(reg.safeParse({ ...validReg, section: "BSN-4D" }).success).toBe(false);
    expect(currentDepartmentAndSection(activeSections(catalog), "College of Nursing", "BSN-4D")).toEqual({ department: "College of Nursing", section: "" });
    expect(departmentOfSection(catalog, "BSN-4D")).toBe("College of Nursing");
    expect(yearLevelFromSection(catalog, "BSN-4D")).toBe("4th Year");
  });

  it("validates what an admin types for a new section", () => {
    expect(sectionInputSchema.parse({ department: "College of Nursing", yearLevel: "1st Year", code: "  bsn-1h " })).toEqual({
      department: "College of Nursing",
      yearLevel: "1st Year",
      code: "BSN-1H",
    });
    const bad = sectionInputSchema.safeParse({ department: "College of Arts", yearLevel: "5th Year", code: "<b>" });
    expect(Object.keys(bad.error?.flatten().fieldErrors ?? {}).sort()).toEqual(["code", "department", "yearLevel"]);
  });
});

describe("section name prefix when adding a section", () => {
  it("learns the prefix from the year's sections and suggests the letter after the last one", () => {
    expect(suggestSectionCode(S, "College of Nursing", "1st Year")).toEqual({ prefix: "BSN-1", next: "H" });
    expect(suggestSectionCode(S, "College of Nursing", "3rd Year")).toEqual({ prefix: "BSN-3", next: "E" });
    expect(suggestSectionCode(S, "College of Pharmacy", "2nd Year")).toEqual({ prefix: "PHARMA-2", next: "B" });
  });

  it("falls back to the college's usual prefix for a year with no sections, and waits for both choices", () => {
    const noFourth = S.filter((s) => s.yearLevel !== "4th Year");
    expect(suggestSectionCode(noFourth, "College of Nursing", "4th Year")).toEqual({ prefix: "BSN-4", next: "A" });
    expect(suggestSectionCode(S, "College of Nursing", "")).toEqual({ prefix: "", next: null });
    expect(suggestSectionCode(S, "", "1st Year")).toEqual({ prefix: "", next: null });
  });

  it("counts hidden sections as taken, and fills a gap only once Z is used", () => {
    const hiddenH = [...S, { code: "BSN-1H", department: "College of Nursing" as const, yearLevel: "1st Year" as const, active: false }];
    expect(suggestSectionCode(hiddenH, "College of Nursing", "1st Year").next).toBe("I");
    const gapped = [...S.filter((s) => s.code !== "BSN-1C"), { code: "BSN-1Z", department: "College of Nursing" as const, yearLevel: "1st Year" as const, active: true }];
    expect(suggestSectionCode(gapped, "College of Nursing", "1st Year").next).toBe("C");
  });

  it("moves a name on the old prefix to the new one, and leaves custom names alone", () => {
    expect(swapSectionPrefix("", "BSN-1", "BSN-2")).toBe("BSN-2");
    expect(swapSectionPrefix("BSN-1", "BSN-1", "BSN-2")).toBe("BSN-2");
    expect(swapSectionPrefix("bsn-1h", "BSN-1", "BSN-2")).toBe("BSN-2H");
    expect(swapSectionPrefix("BSN-1H", "BSN-1", "PHARMA-1")).toBe("PHARMA-1H");
    expect(swapSectionPrefix("NURSING IRREG", "BSN-1", "BSN-2")).toBe("NURSING IRREG");
    expect(swapSectionPrefix("BSN-10A", "BSN-1", "BSN-2")).toBe("BSN-10A");
  });
});
