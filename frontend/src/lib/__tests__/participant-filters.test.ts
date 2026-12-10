import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveFilters,
  normalizeParticipantFilters,
  parseParticipantSearch,
  participantsQuery,
  auditFilters,
  describeFilters,
  filterSlug,
  sectionAfterDepartmentChange,
  sectionAfterYearLevelChange,
  sectionGroupsFor,
} from "@/lib/participant-filters";
import { DEFAULT_SECTIONS as S } from "@/lib/schemas";
import { makeFakeDb } from "./helpers/fake-db";
import { studentIdDigest } from "@/lib/crypto/tokens";
import { envelopePreview } from "@/lib/redact";

let listData: unknown[] = [];
const fake = makeFakeDb(() => ({ data: listData, count: listData.length } as never));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }));

const { listParticipants } = await import("@/lib/services/events");

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";
const NONE = { q: "", department: "", yearLevel: "", section: "", status: "" } as const;

describe("section dropdown for the participants filter", () => {
  it("shows every college's groups for All, and only the chosen college's otherwise", () => {
    const years = ["1st Year", "2nd Year", "3rd Year", "4th Year"];
    expect(sectionGroupsFor(S, "").map((g) => g.label)).toEqual([...years.map((y) => `Nursing · ${y}`), ...years.map((y) => `Pharmacy · ${y}`)]);
    expect(sectionGroupsFor(S, "College of Nursing").map((g) => g.label)).toEqual(years.map((y) => `Nursing · ${y}`));
    expect(sectionGroupsFor(S, "College of Nursing").flatMap((g) => g.sections)).toHaveLength(21);
    expect(sectionGroupsFor(S, "College of Pharmacy").flatMap((g) => g.sections)).toEqual(["PHARMA-1A", "PHARMA-2A", "PHARMA-3A", "PHARMA-4A"]);
  });

  it("lists sections an admin added, under their year level", () => {
    const added = [...S, { code: "BSN-1H", department: "College of Nursing" as const, yearLevel: "1st Year" as const, active: true }];
    expect(sectionGroupsFor(added, "College of Nursing", "1st Year")).toEqual([
      { label: "Nursing · 1st Year", sections: ["BSN-1A", "BSN-1B", "BSN-1C", "BSN-1D", "BSN-1E", "BSN-1F", "BSN-1G", "BSN-1H"] },
    ]);
  });

  it("clears a section that doesn't belong to the newly chosen college", () => {
    expect(sectionAfterDepartmentChange(S, "BSN-2B", "College of Pharmacy")).toBe("");
    expect(sectionAfterDepartmentChange(S, "PHARMA-1A", "College of Nursing")).toBe("");
  });

  it("keeps a section that fits, and any section when switching to All", () => {
    expect(sectionAfterDepartmentChange(S, "BSN-2B", "College of Nursing")).toBe("BSN-2B");
    expect(sectionAfterDepartmentChange(S, "PHARMA-3A", "")).toBe("PHARMA-3A");
    expect(sectionAfterDepartmentChange(S, "", "College of Nursing")).toBe("");
  });
});

describe("year level filter", () => {
  it("narrows the section list to the chosen year, dropping empty groups", () => {
    expect(sectionGroupsFor(S, "", "2nd Year")).toEqual([
      { label: "Nursing · 2nd Year", sections: ["BSN-2A", "BSN-2B", "BSN-2C", "BSN-2D", "BSN-2E", "BSN-2F"] },
      { label: "Pharmacy · 2nd Year", sections: ["PHARMA-2A"] },
    ]);
    expect(sectionGroupsFor(S, "College of Pharmacy", "4th Year")).toEqual([{ label: "Pharmacy · 4th Year", sections: ["PHARMA-4A"] }]);
  });

  it("clears a section from another year, keeps one that fits", () => {
    expect(sectionAfterYearLevelChange(S, "BSN-2B", "3rd Year")).toBe("");
    expect(sectionAfterYearLevelChange(S, "BSN-3A", "3rd Year")).toBe("BSN-3A");
    expect(sectionAfterYearLevelChange(S, "BSN-3A", "")).toBe("BSN-3A");
  });

  it("validates the year level and drops a section that doesn't fit it", () => {
    expect(normalizeParticipantFilters(S, { yearLevel: "5th Year" }).yearLevel).toBe("");
    expect(normalizeParticipantFilters(S, { yearLevel: "2nd Year", section: "bsn-2b" })).toMatchObject({ yearLevel: "2nd Year", section: "BSN-2B" });
    expect(normalizeParticipantFilters(S, { yearLevel: "1st Year", section: "BSN-2B" })).toMatchObject({ yearLevel: "1st Year", section: "" });
    expect(hasActiveFilters({ ...NONE, yearLevel: "1st Year" })).toBe(true);
  });

  it("names, logs and summarizes it", () => {
    const f = { ...NONE, department: "College of Nursing", yearLevel: "2nd Year" } as const;
    expect(filterSlug(f)).toBe("nursing-year-2");
    expect(filterSlug({ ...f, section: "BSN-2B" })).toBe("bsn-2b");
    expect(auditFilters(f)).toMatchObject({ department: "College of Nursing", year_level: "2nd Year" });
    expect(describeFilters(f)).toEqual(["College of Nursing", "2nd Year"]);
    expect(describeFilters({ ...f, section: "BSN-2B" })).toEqual(["College of Nursing", "BSN-2B"]);
  });

  it("filters the participants list by year level", async () => {
    fake.calls.length = 0;
    await listParticipants({ eventId: EVENT, page: 1, pageSize: 25, yearLevel: "3rd Year" });
    expect(fake.calls[0].filters).toContainEqual(["eq", "year_level", "3rd Year"]);
  });
});

describe("normalizeParticipantFilters", () => {
  it("keeps valid values and upper-cases the section", () => {
    expect(normalizeParticipantFilters(S, { q: " ana ", department: "College of Nursing", section: "bsn-1a", status: "checked_in" })).toEqual({
      q: "ana",
      department: "College of Nursing",
      yearLevel: "",
      section: "BSN-1A",
      status: "checked_in",
    });
  });

  it("lets All colleges pair with any known section", () => {
    expect(normalizeParticipantFilters(S, { section: "PHARMA-4A" })).toMatchObject({ department: "", section: "PHARMA-4A" });
  });

  it("drops unknown colleges, sections and statuses, and a section from another college", () => {
    expect(normalizeParticipantFilters(S, { department: "College of Nursing and Pharmacy", section: "BSN 2-B", status: "deleted" })).toEqual(NONE);
    expect(normalizeParticipantFilters(S, { department: "College of Pharmacy", section: "BSN-1A" })).toMatchObject({ department: "College of Pharmacy", section: "" });
  });

  it("no longer offers cancelled as a status filter", () => {
    expect(normalizeParticipantFilters(S, { status: "cancelled" }).status).toBe("");
  });

  it("reports whether any filter is active", () => {
    expect(hasActiveFilters(NONE)).toBe(false);
    expect(hasActiveFilters({ ...NONE, department: "College of Nursing" })).toBe(true);
  });
});

describe("participantsQuery (filter + pagination links)", () => {
  it("keeps every filter, including the college, across pages", () => {
    const f = { q: "ana", department: "College of Nursing", yearLevel: "1st Year", section: "BSN-1A", status: "completed" } as const;
    expect(participantsQuery(EVENT, f, 3)).toBe(`event=${EVENT}&q=ana&department=College+of+Nursing&yearLevel=1st+Year&section=BSN-1A&status=completed&page=3`);
  });

  it("omits empty filters and page 1", () => {
    expect(participantsQuery(EVENT, NONE, 1)).toBe(`event=${EVENT}`);
  });
});

describe("listParticipants order", () => {
  beforeEach(() => {
    fake.calls.length = 0;
    listData = [];
  });
  const base = { eventId: EVENT, page: 3, pageSize: 25 };

  it("reads the flattened view and orders by attendance progress across every page", async () => {
    await listParticipants(base);
    const call = fake.calls[0];
    expect(call.table).toBe("participant_list_view");
    expect(call.filters.filter(([op]) => op === "order")).toEqual([
      ["order", "status_rank", { ascending: true }],
      ["order", "time_out_at", { ascending: false, nullsFirst: false }],
      ["order", "time_in_at", { ascending: false, nullsFirst: false }],
      ["order", "registered_at", { ascending: false }],
    ]);
    // Ordering happens before paging, in the database: page 3 is rows 50-74 of the ordered list.
    expect(call.filters.at(-1)).toEqual(["range", 50, 74]);
  });

  it("filters by status on the view's column, never counting cancelled registrations", async () => {
    await listParticipants({ ...base, status: "checked_in" });
    expect(fake.calls[0].filters).toContainEqual(["eq", "attendance_status", "checked_in"]);
    expect(fake.calls[0].filters).toContainEqual(["neq", "registration_status", "cancelled"]);
    expect(fake.calls[0].columns).not.toContain("!inner");
  });

  it("returns rows in the shape the page renders (attendance nested, null without a record)", async () => {
    const reg = { id: "r1", reference_code: "SA-1", section: "BSN-1A", registration_status: "registered", registered_at: "t0", participant_name_encrypted: "n", student_id_encrypted: "s" };
    listData = [
      { ...reg, time_in_at: "t1", time_out_at: "t2", attendance_status: "completed" },
      { ...reg, id: "r2", time_in_at: null, time_out_at: null, attendance_status: null },
    ];
    const { rows, total } = await listParticipants(base);
    expect(total).toBe(2);
    expect(rows[0]).toEqual({ ...reg, attendance: { time_in_at: "t1", time_out_at: "t2", status: "completed" } });
    expect(rows[1]).toEqual({ ...reg, id: "r2", attendance: null });
  });
});

describe("listParticipants filtering", () => {
  beforeEach(() => {
    fake.calls.length = 0;
    listData = [];
  });
  const base = { eventId: EVENT, page: 2, pageSize: 25 };
  const filters = () => fake.calls[0].filters;

  it("applies exact college and section matches together with paging", async () => {
    await listParticipants({ ...base, department: "College of Pharmacy", section: "PHARMA-2A" });
    expect(filters()).toEqual(
      expect.arrayContaining([
        ["eq", "event_id", EVENT],
        ["eq", "department", "College of Pharmacy"],
        ["eq", "section", "PHARMA-2A"],
      ]),
    );
    expect(filters().some(([op]) => op === "ilike")).toBe(false);
  });

  it("ignores values that aren't a known college or section", async () => {
    await listParticipants({ ...base, department: "Hacker College", section: "%' or 1=1" });
    expect(filters().filter(([op, col]) => op === "eq" && (col === "department" || col === "section"))).toEqual([]);
  });

  it("returns the exact count for the filtered rows", async () => {
    await expect(listParticipants({ ...base, department: "College of Nursing" })).resolves.toEqual({ rows: [], total: 0 });
  });
});

describe("participant search without decrypting", () => {
  it.each([["2020001234"], [" 2020-001234 "], ["2020 001 234"]])("treats %o as a student ID", (q) => {
    expect(parseParticipantSearch(q)).toEqual({ kind: "studentId", studentId: "2020001234" });
  });

  it("treats anything else as (part of) a reference code, upper-cased", () => {
    expect(parseParticipantSearch("sa-k7qm")).toEqual({ kind: "reference", term: "SA-K7QM" });
    expect(parseParticipantSearch("202000123")).toEqual({ kind: "reference", term: "202000123" });
  });

  it("strips LIKE wildcards and symbols, matching nothing when nothing is left", () => {
    expect(parseParticipantSearch("SA_%K7")).toEqual({ kind: "reference", term: "SAK7" });
    expect(parseParticipantSearch("%%")).toEqual({ kind: "noMatch" });
    expect(parseParticipantSearch("  ")).toBeNull();
  });
});

describe("listParticipants search", () => {
  beforeEach(() => {
    fake.calls.length = 0;
    listData = [];
  });
  const base = { eventId: EVENT, page: 1, pageSize: 25 };
  const filters = () => fake.calls[0].filters;

  it("finds a student ID by its lookup digest (the ID itself never reaches the query)", async () => {
    await listParticipants({ ...base, q: "2020-001234" });
    expect(filters()).toContainEqual(["eq", "student_id_lookup_digest", studentIdDigest("2020001234")]);
    expect(JSON.stringify(filters())).not.toContain("2020001234");
  });

  it("finds a reference code by partial match", async () => {
    await listParticipants({ ...base, q: "k7qm" });
    expect(filters()).toContainEqual(["ilike", "reference_code", "%K7QM%"]);
  });

  it("returns nothing for a search with no usable characters", async () => {
    await listParticipants({ ...base, q: "%_%" });
    expect(filters()).toContainEqual(["eq", "reference_code", ""]);
    expect(filters().some(([op]) => op === "ilike")).toBe(false);
  });
});

describe("envelopePreview", () => {
  it("shortens a 3DES envelope and never shows it whole", () => {
    const env = "v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB.CCCCCCCCCCCC";
    expect(envelopePreview(env)).toBe(`${env.slice(0, 12)}…${env.slice(-6)}`);
    expect(envelopePreview(null)).toBe("Encrypted");
  });
});
