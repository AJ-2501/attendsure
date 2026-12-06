import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD, tdesEncrypt } from "@/lib/crypto/tdes";
import { studentIdDigest } from "@/lib/crypto/tokens";
import { makeFakeDb, type DbCall, type DbResult } from "./helpers/fake-db";

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";

class Forbidden extends Error {}
const requirePermission = vi.fn();
const checkRateLimit = vi.fn();
const getEventById = vi.fn();
let resolve: (c: DbCall) => DbResult = () => ({});
const fake = makeFakeDb((c) => resolve(c));

vi.mock("@/lib/auth/session", () => ({ requirePermission, AuthError: Forbidden }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit }));
vi.mock("@/lib/services/events", () => ({ getEventById }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));

const { POST } = await import("@/app/api/reports/export/route");
const { csvCell, CSV_HEADER, surnameSortKey } = await import("@/lib/services/attendance");

const REG = {
  id: "r1",
  reference_code: "SA-ABCD-EFGH",
  participant_name_encrypted: tdesEncrypt("Juan Dela Cruz", FIELD.name),
  student_id_encrypted: tdesEncrypt("2020001234", FIELD.studentId),
  section: "BSN-1A",
  year_level: "1st Year",
  department: "College of Nursing",
  registration_status: "registered",
  registered_at: "2026-11-01T01:00:00Z",
  attendance_records: { time_in_at: null, time_out_at: null, status: "absent" },
};

const post = (body: unknown) =>
  POST(new Request("http://localhost/api/reports/export", { method: "POST", body: JSON.stringify(body) }) as never);
const VALID = { eventId: EVENT, decryptedBy: "Maria Santos", reason: "Submitting attendance to the Dean" };
const audits = () => fake.calls.filter((c) => c.table === "attendance_audit_logs" && c.op === "insert");
const registrationReads = () => fake.calls.filter((c) => c.table === "registrations");

describe("csvCell", () => {
  it.each(["=HYPERLINK(\"x\")", "+1", "-2", "@SUM(A1)", "\tx", "\rx"])("neutralizes a formula-like value %o", (v) => {
    expect(csvCell(v)).toBe(`"'${v.replace(/"/g, '""')}"`);
  });
  it("quotes plain values and escapes quotes", () => {
    expect(csvCell('Juan "JD" Cruz')).toBe('"Juan ""JD"" Cruz"');
    expect(csvCell(null)).toBe('""');
  });
});

describe("surnameSortKey", () => {
  it.each([
    ["Juan Dela Cruz", "Dela Cruz"],
    ["Juan P. Dela Cruz", "Dela Cruz"],
    ["Maria Clara de la Cruz", "de la Cruz"],
    ["Ana de los Reyes", "de los Reyes"],
    ["Pedro Del Rosario", "Del Rosario"],
    ["Jose San Juan", "San Juan"],
    ["Rosa Sta. Maria", "Sta. Maria"],
    ["Luz Santa Ana", "Santa Ana"],
    ["Andres Bonifacio", "Bonifacio"],
    ["Andres Bonifacio Jr.", "Bonifacio"],
    ["Andres Bonifacio jr", "Bonifacio"],
    ["Jose Rizal III", "Rizal"],
    ["Juan Dela Cruz, Jr.", "Dela Cruz"],
    ["Cruz, Juan", "Cruz"],
    ["Dela Cruz, Juan P.", "Dela Cruz"],
    ["  Juan   Santos  ", "Santos"],
    ["Madonna", "Madonna"],
    ["De Leon", "Leon"], // the first word is always a given name
    ["", ""],
  ])("files %o under %o", (name, key) => {
    expect(surnameSortKey(name)).toBe(key);
  });
});

describe("POST /api/reports/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.calls.length = 0;
    requirePermission.mockResolvedValue({ profileId: "staff1", role: "event_admin" });
    checkRateLimit.mockResolvedValue(true);
    getEventById.mockResolvedValue({ id: EVENT, name: "Nursing Week 2026!", timezone: "Asia/Manila" });
    resolve = (c) => (c.table === "registrations" ? { data: [REG, { ...REG, participant_name_encrypted: tdesEncrypt("=CMD()", FIELD.name) }] } : {});
  });

  it("requires the records.decrypt permission", async () => {
    await post(VALID);
    expect(requirePermission).toHaveBeenCalledWith("records.decrypt");
  });

  it("returns 429 when the staff member exceeds the export rate limit", async () => {
    checkRateLimit.mockResolvedValue(false);
    const res = await post(VALID);
    expect(res.status).toBe(429);
    expect(checkRateLimit).toHaveBeenCalledWith("export", "staff1", false);
    expect(audits()).toHaveLength(0);
    expect(registrationReads()).toHaveLength(0);
  });

  it.each([
    [{ ...VALID, reason: "no" }, "reason"],
    [{ ...VALID, decryptedBy: "" }, "decryptedBy"],
    [{ ...VALID, decryptedBy: "=cmd" }, "decryptedBy"],
    [{ ...VALID, eventId: "nope" }, "eventId"],
  ])("rejects an invalid request (%o) before decrypting anything", async (body, field) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect((await res.json()).error.fields[field]).toBeDefined();
    expect(audits()).toHaveLength(0);
    expect(registrationReads()).toHaveLength(0);
  });

  it("fails closed (503) when the audit entry can't be written", async () => {
    resolve = (c) => (c.table === "attendance_audit_logs" ? { error: { message: "down" } } : {});
    const res = await post(VALID);
    expect(res.status).toBe(503);
    expect(registrationReads()).toHaveLength(0);
  });

  it("logs who exported and why, then returns a decrypted, injection-safe CSV", async () => {
    const res = await post(VALID);
    expect(res.status).toBe(200);
    expect(audits()[0].payload).toMatchObject({
      event_id: EVENT,
      actor_user_id: "staff1",
      action: "report.export_csv",
      metadata: {
        decrypted_by: "Maria Santos",
        reason: "Submitting attendance to the Dean",
        filters: { department: null, section: null, status: null, q: null },
      },
    });
    expect(res.headers.get("X-Row-Count")).toBe("2");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="attendance-nursing-week-2026-\d{4}-\d{2}-\d{2}\.csv"$/);

    const csv = (await res.text()).replace(/^\uFEFF/, "");
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(CSV_HEADER);
    expect(lines[0].startsWith("reference_code,name,student_id,")).toBe(true);
    expect(lines[0]).not.toMatch(/_ref/);
    const juan = lines.find((l) => l.includes("Juan Dela Cruz"))!;
    expect(juan).toContain('"Juan Dela Cruz","2020001234"');
    expect(juan).not.toContain("v1.");
    expect(lines.some((l) => l.includes(`"'=CMD()"`))).toBe(true);
  });

  it("sorts rows alphabetically by surname (case-insensitive), then full name, then reference code", async () => {
    const reg = (ref: string, name: string) => ({ ...REG, reference_code: ref, participant_name_encrypted: tdesEncrypt(name, FIELD.name) });
    resolve = (c) =>
      c.table === "registrations"
        ? {
            data: [
              reg("SA-0001", "Maria Santos"),
              reg("SA-0002", "Juan Dela Cruz"),
              reg("SA-0003", "Ana de los Reyes"),
              reg("SA-0004", "Pedro Abad Jr."),
              reg("SA-0006", "Luis Bautista"),
              reg("SA-0005", "Luis Bautista"),
              reg("SA-0007", "Andres bautista"),
              reg("SA-0008", "Cruz, Ramon"),
            ],
          }
        : {};
    const res = await post(VALID);
    const lines = (await res.text()).replace(/^﻿/, "").split("\r\n").slice(1);
    expect(lines.map((l) => l.slice(0, l.indexOf(",")))).toEqual(
      ["SA-0004", "SA-0007", "SA-0005", "SA-0006", "SA-0008", "SA-0003", "SA-0002", "SA-0001"].map((r) => `"${r}"`),
    );
  });

  it("returns 404 for an event that no longer exists, without logging an export", async () => {
    getEventById.mockResolvedValue(null);
    const res = await post(VALID);
    expect(res.status).toBe(404);
    expect(audits()).toHaveLength(0);
  });

  describe("with the Participants filters applied", () => {
    const query = () => registrationReads()[0];
    const has = (...f: unknown[]) => query().filters.some((x) => JSON.stringify(x) === JSON.stringify(f));

    it("exports only the matching registrations, with the same rules as the list", async () => {
      const res = await post({ ...VALID, filters: { department: "College of Nursing", section: "bsn-2b", status: "completed" } });
      expect(res.status).toBe(200);
      expect(has("eq", "event_id", EVENT)).toBe(true);
      expect(has("eq", "department", "College of Nursing")).toBe(true);
      expect(has("eq", "section", "BSN-2B")).toBe(true);
      // A status filter needs the inner join so non-matching registrations drop out (and cancelled never count).
      expect(query().columns).toContain("attendance_records!inner(");
      expect(has("eq", "attendance_records.status", "completed")).toBe(true);
      expect(has("neq", "registration_status", "cancelled")).toBe(true);
      expect(res.headers.get("Content-Disposition")).toMatch(/filename="attendance-nursing-week-2026-bsn-2b-completed-\d{4}-\d{2}-\d{2}\.csv"/);
    });

    it("records the filters in the audit log, never a searched student ID itself", async () => {
      await post({ ...VALID, filters: { q: "2020-001234", department: "College of Pharmacy" } });
      expect(audits()[0].payload).toMatchObject({ metadata: { filters: { department: "College of Pharmacy", q: "[student ID]" } } });
      expect(JSON.stringify(audits()[0].payload)).not.toContain("2020001234");
      expect(has("eq", "student_id_lookup_digest", studentIdDigest("2020001234"))).toBe(true);
    });

    it("searches reference codes like the list, and never puts the search in the file name", async () => {
      const res = await post({ ...VALID, filters: { q: "k7qm" } });
      expect(has("ilike", "reference_code", "%K7QM%")).toBe(true);
      expect(audits()[0].payload).toMatchObject({ metadata: { filters: { q: "k7qm" } } });
      expect(res.headers.get("Content-Disposition")).toMatch(/attendance-nursing-week-2026-filtered-/);
    });

    it("exports an empty file (header only) for a search that can match nothing", async () => {
      resolve = (c) => (c.table === "registrations" ? { data: [] } : {});
      const res = await post({ ...VALID, filters: { q: "%%" } });
      expect(has("eq", "reference_code", "")).toBe(true);
      expect((await res.text()).replace(/^\uFEFF/, "")).toBe(CSV_HEADER);
      expect(res.headers.get("X-Row-Count")).toBe("0");
    });

    it("drops unknown or mismatched filter values instead of querying with them", async () => {
      await post({ ...VALID, filters: { department: "College of Pharmacy", section: "BSN-1A", status: "deleted" } });
      expect(has("eq", "department", "College of Pharmacy")).toBe(true);
      expect(query().filters.some(([, col]) => col === "section" || col === "attendance_records.status")).toBe(false);
      expect(query().columns).not.toContain("!inner");
    });

    it("exports the whole event when no filters are sent", async () => {
      await post(VALID);
      expect(query().filters).toEqual([["eq", "event_id", EVENT], ["order", "registered_at"], ["order", "id"], ["range", 0, 999]]);
    });
  });

  it("reads every page of a large event instead of stopping at PostgREST's 1000-row limit", async () => {
    const page = (n: number) => Array.from({ length: n }, (_, i) => ({ ...REG, id: `r${i}`, reference_code: `SA-AAAA-${String(i).padStart(4, "0")}` }));
    // 1000 + 1000 + 500 rows: the export must ask for three ranges and hold all 2500 rows.
    resolve = (c) => {
      if (c.table !== "registrations") return {};
      const range = c.filters.find(([name]) => name === "range") as [string, number, number] | undefined;
      const from = range?.[1] ?? 0;
      return { data: page(from >= 2000 ? 500 : 1000) };
    };
    const res = await post(VALID);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Row-Count")).toBe("2500");
    expect(registrationReads().map((c) => c.filters.find(([n]) => n === "range"))).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
      ["range", 2000, 2999],
    ]);
  });
});
