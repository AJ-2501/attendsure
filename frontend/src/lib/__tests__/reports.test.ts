import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb, type DbCall } from "./helpers/fake-db";

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";

type Row = { department: string | null; year_level: string | null; section: string | null; time_in_at: string | null; time_out_at: string | null };
let rows: Row[] = [];
let total = 0;
const fake = makeFakeDb((c: DbCall) => {
  if (c.columns === "id") return { count: total } as never;
  const range = c.filters.find(([op]) => op === "range") as [string, number, number] | undefined;
  return { data: range ? rows.slice(range[1], range[2] + 1) : rows };
});
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }));

const { getFilteredEventReport } = await import("@/lib/services/attendance");

const row = (section: string | null, year: string | null, dept: string | null, timeIn = false, timeOut = false): Row => ({
  department: dept,
  year_level: year,
  section,
  time_in_at: timeIn ? "t" : null,
  time_out_at: timeOut ? "t" : null,
});
const reads = () => fake.calls.filter((c) => c.columns !== "id");

describe("getFilteredEventReport", () => {
  beforeEach(() => {
    fake.calls.length = 0;
    rows = [
      row("BSN-2B", "2nd Year", "College of Nursing", true, true),
      row("BSN-1A", "1st Year", "College of Nursing", true),
      row("PHARMA-1A", "1st Year", "College of Pharmacy"),
      row("BSN-1A", "1st Year", "College of Nursing", true, true),
      row(null, null, null),
    ];
    total = 6; // one cancelled registration on top: the PDF export of this slice holds 6 rows
  });

  it("reads only non-PII columns of non-cancelled registrations, with the chosen filters", async () => {
    await getFilteredEventReport(EVENT, { department: "College of Nursing", yearLevel: "1st Year", section: "BSN-1A" });
    const read = reads()[0];
    expect(read.table).toBe("participant_list_view");
    expect(read.columns).toBe("department, year_level, section, time_in_at, time_out_at");
    expect(read.columns).not.toMatch(/encrypted|digest|reference/);
    expect(read.filters).toEqual(
      expect.arrayContaining([
        ["eq", "event_id", EVENT],
        ["eq", "department", "College of Nursing"],
        ["eq", "year_level", "1st Year"],
        ["eq", "section", "BSN-1A"],
        ["neq", "registration_status", "cancelled"],
      ]),
    );
  });

  it("totals and breaks down the same rows, in the forms' order with unknown groups last", async () => {
    const r = await getFilteredEventReport(EVENT);
    expect(r.stats).toEqual({ registered: 5, timed_in: 3, timed_out: 2 });
    expect(r.matching).toBe(6);
    expect(r.departmentData.map((d) => d.label)).toEqual(["College of Nursing", "College of Pharmacy", "(none)"]);
    expect(r.departmentData[0]).toEqual({ label: "College of Nursing", registered: 3, timed_in: 3, timed_out: 2 });
    expect(r.yearData.map((d) => [d.label, d.registered])).toEqual([["1st Year", 3], ["2nd Year", 1], ["(none)", 1]]);
    expect(r.sectionData.map((d) => d.label)).toEqual(["BSN-1A", "BSN-2B", "PHARMA-1A", "(none)"]);
  });

  it("reads every page of a large event (past the 1000-row response cap)", async () => {
    rows = Array.from({ length: 2345 }, (_, i) => row("BSN-1A", "1st Year", "College of Nursing", i % 2 === 0));
    const r = await getFilteredEventReport(EVENT);
    expect(r.stats.registered).toBe(2345);
    expect(r.stats.timed_in).toBe(1173);
    expect(reads().map((c) => c.filters.find(([op]) => op === "range"))).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
      ["range", 2000, 2999],
    ]);
  });
});
