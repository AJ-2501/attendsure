import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasActiveFilters,
  normalizeParticipantFilters,
  parseParticipantSearch,
  participantsQuery,
  sectionAfterDepartmentChange,
  sectionGroupsFor,
} from "@/lib/participant-filters";
import { makeFakeDb } from "./helpers/fake-db";
import { studentIdDigest } from "@/lib/crypto/tokens";
import { envelopePreview } from "@/lib/redact";

const fake = makeFakeDb(() => ({ data: [], count: 0 } as never));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }));

const { listParticipants } = await import("@/lib/services/events");

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";
const NONE = { q: "", department: "", section: "", status: "" } as const;

describe("section dropdown for the participants filter", () => {
  it("shows every college's groups for All, and only the chosen college's otherwise", () => {
    expect(sectionGroupsFor("").map((g) => g.label)).toEqual([...["NURSING · BSN-1", "NURSING · BSN-2", "NURSING · BSN-3", "NURSING · BSN-4"], "PHARMACY"]);
    expect(sectionGroupsFor("College of Nursing").map((g) => g.label)).toEqual(["NURSING · BSN-1", "NURSING · BSN-2", "NURSING · BSN-3", "NURSING · BSN-4"]);
    expect(sectionGroupsFor("College of Nursing").flatMap((g) => g.sections)).toHaveLength(21);
    expect(sectionGroupsFor("College of Pharmacy")).toEqual([{ label: "PHARMACY", sections: ["PHARMA-1A", "PHARMA-2A", "PHARMA-3A", "PHARMA-4A"] }]);
  });

  it("clears a section that doesn't belong to the newly chosen college", () => {
    expect(sectionAfterDepartmentChange("BSN-2B", "College of Pharmacy")).toBe("");
    expect(sectionAfterDepartmentChange("PHARMA-1A", "College of Nursing")).toBe("");
  });

  it("keeps a section that fits, and any section when switching to All", () => {
    expect(sectionAfterDepartmentChange("BSN-2B", "College of Nursing")).toBe("BSN-2B");
    expect(sectionAfterDepartmentChange("PHARMA-3A", "")).toBe("PHARMA-3A");
    expect(sectionAfterDepartmentChange("", "College of Nursing")).toBe("");
  });
});

describe("normalizeParticipantFilters", () => {
  it("keeps valid values and upper-cases the section", () => {
    expect(normalizeParticipantFilters({ q: " ana ", department: "College of Nursing", section: "bsn-1a", status: "checked_in" })).toEqual({
      q: "ana",
      department: "College of Nursing",
      section: "BSN-1A",
      status: "checked_in",
    });
  });

  it("lets All colleges pair with any known section", () => {
    expect(normalizeParticipantFilters({ section: "PHARMA-4A" })).toMatchObject({ department: "", section: "PHARMA-4A" });
  });

  it("drops unknown colleges, sections and statuses, and a section from another college", () => {
    expect(normalizeParticipantFilters({ department: "College of Nursing and Pharmacy", section: "BSN 2-B", status: "deleted" })).toEqual(NONE);
    expect(normalizeParticipantFilters({ department: "College of Pharmacy", section: "BSN-1A" })).toMatchObject({ department: "College of Pharmacy", section: "" });
  });

  it("no longer offers cancelled as a status filter", () => {
    expect(normalizeParticipantFilters({ status: "cancelled" }).status).toBe("");
  });

  it("reports whether any filter is active", () => {
    expect(hasActiveFilters(NONE)).toBe(false);
    expect(hasActiveFilters({ ...NONE, department: "College of Nursing" })).toBe(true);
  });
});

describe("participantsQuery (filter + pagination links)", () => {
  it("keeps every filter, including the college, across pages", () => {
    const f = { q: "ana", department: "College of Nursing", section: "BSN-1A", status: "completed" } as const;
    expect(participantsQuery(EVENT, f, 3)).toBe(`event=${EVENT}&q=ana&department=College+of+Nursing&section=BSN-1A&status=completed&page=3`);
  });

  it("omits empty filters and page 1", () => {
    expect(participantsQuery(EVENT, NONE, 1)).toBe(`event=${EVENT}`);
  });
});

describe("listParticipants filtering", () => {
  beforeEach(() => {
    fake.calls.length = 0;
  });
  const base = { eventId: EVENT, page: 2, pageSize: 25, sort: "registered_at", dir: "desc" };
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
  });
  const base = { eventId: EVENT, page: 1, pageSize: 25, sort: "registered_at", dir: "desc" };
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
