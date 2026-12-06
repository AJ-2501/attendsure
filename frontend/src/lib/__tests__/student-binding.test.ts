import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD, tdesEncrypt } from "@/lib/crypto/tdes";
import { studentIdDigest } from "@/lib/crypto/tokens";
import { verifiedGoogleName } from "@/lib/schemas";
import { makeFakeDb, type DbCall, type DbResult } from "./helpers/fake-db";

let resolve: (c: DbCall) => DbResult = () => ({});
const fake = makeFakeDb((c) => resolve(c));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("@/lib/services/registrations", () => ({ registerParticipant: vi.fn() }));
vi.mock("@/lib/services/events", () => ({ listPublishedEvents: vi.fn(async () => []) }));
vi.mock("@/lib/services/credentials", () => ({ selfIssueCredential: vi.fn() }));

const { completeStudentRegistration, updateStudentProfile, STUDENT_ID_TAKEN_MESSAGE } = await import("@/lib/services/students");

const DETAILS = { fullName: "Juan Dela Cruz", studentId: "2020001234", section: "BSN-1A", yearLevel: "1st Year", department: "College of Nursing" } as const;
const DIGEST = studentIdDigest("2020001234");

/** profiles reads: own row by id (eq) vs. other holders of a digest (neq). */
function db({ ownDigest = null as string | null, takenBy = [] as { id: string }[], updateError = null as DbResult["error"] }) {
  return (c: DbCall): DbResult => {
    if (c.table === "profiles" && c.op === "select") {
      return c.filters.some(([f]) => f === "neq") ? { data: takenBy } : { data: { student_id_digest: ownDigest } };
    }
    if (c.table === "profiles" && c.op === "update") return { error: updateError };
    return {};
  };
}

const writes = (table: string) => fake.calls.filter((c) => c.table === table && c.op !== "select");

describe("one-time student ID binding", () => {
  beforeEach(() => {
    fake.calls.length = 0;
  });

  it("binds a free student ID, encrypts the details, and writes an audit entry", async () => {
    resolve = db({});
    await expect(completeStudentRegistration("p1", DETAILS, { nameSource: "google" })).resolves.toEqual({ ok: true });
    const [update] = writes("profiles");
    expect(update.payload).toMatchObject({ student_id_digest: DIGEST, section: "BSN-1A" });
    expect(JSON.stringify(update.payload)).not.toContain("2020001234");
    const [audit] = writes("attendance_audit_logs");
    expect(audit.payload).toMatchObject({ actor_user_id: "p1", action: "student.registered", metadata: { name_source: "google" } });
    expect(JSON.stringify(audit.payload)).not.toContain("2020001234");
  });

  it("rejects a student ID another Google account already holds", async () => {
    resolve = db({ takenBy: [{ id: "p2" }] });
    const r = await completeStudentRegistration("p1", DETAILS, { nameSource: "google" });
    expect(r).toEqual({ ok: false, fields: { studentId: [STUDENT_ID_TAKEN_MESSAGE] } });
    expect(writes("profiles")).toHaveLength(0);
    expect(writes("attendance_audit_logs")).toHaveLength(0);
  });

  it("maps a Postgres unique violation (23505, concurrent claim) to the same field error", async () => {
    resolve = db({ updateError: { code: "23505", message: "duplicate key value" } });
    const r = await completeStudentRegistration("p1", DETAILS, { nameSource: "google" });
    expect(r).toEqual({ ok: false, fields: { studentId: [STUDENT_ID_TAKEN_MESSAGE] } });
    expect(writes("attendance_audit_logs")).toHaveLength(0);
  });

  it("holds a legacy account to the student ID it already claimed", async () => {
    resolve = db({ ownDigest: studentIdDigest("2020009999") });
    const r = await completeStudentRegistration("p1", DETAILS, { nameSource: "google" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.fields.studentId?.[0]).toMatch(/different Student ID/);
    expect(writes("profiles")).toHaveLength(0);
  });
});

describe("locked name and student ID after registration", () => {
  beforeEach(() => {
    fake.calls.length = 0;
    // getStudentProfile's read returns the encrypted saved row; writes succeed.
    resolve = (c) =>
      c.table === "profiles" && c.op === "select"
        ? {
            data: {
              full_name_encrypted: tdesEncrypt("Juan Dela Cruz", FIELD.profileName),
              student_id_encrypted: tdesEncrypt("2020001234", FIELD.profileStudentId),
              section: "BSN-1A",
              year_level: "1st Year",
              department: "College of Nursing and Pharmacy",
            },
          }
        : {};
  });

  const EDIT = { section: "bsn-2b", department: "College of Nursing" };

  it("updates college and section, deriving the year level", async () => {
    await expect(updateStudentProfile("p1", EDIT)).resolves.toEqual({ ok: true });
    const [update] = writes("profiles");
    expect(update.payload).toEqual({ section: "BSN-2B", year_level: "2nd Year", department: "College of Nursing" });
  });

  it("saves the section's college, never the legacy combined one, from a stale form", async () => {
    await expect(updateStudentProfile("p1", { section: "PHARMA-2A", department: "College of Nursing and Pharmacy" })).resolves.toEqual({ ok: true });
    expect(writes("profiles")[0].payload).toEqual({ section: "PHARMA-2A", year_level: "2nd Year", department: "College of Pharmacy" });
  });

  it("rejects a tampered student ID change", async () => {
    const r = await updateStudentProfile("p1", { ...EDIT, studentId: "2020009999" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.fields.studentId?.[0]).toMatch(/permanently linked/);
    expect(writes("profiles")).toHaveLength(0);
  });

  it("rejects a tampered full name change", async () => {
    const r = await updateStudentProfile("p1", { ...EDIT, fullName: "Maria Clara Santos" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.fields.fullName?.[0]).toMatch(/Google account/);
    expect(writes("profiles")).toHaveLength(0);
  });

  it("accepts the unchanged locked values echoed back", async () => {
    await expect(updateStudentProfile("p1", { ...EDIT, studentId: "2020-001234", fullName: "juan dela cruz" })).resolves.toEqual({ ok: true });
  });
});

describe("Google display name auto-fill", () => {
  it("normalizes a usable Google name", () => {
    expect(verifiedGoogleName("  JUAN   dela cruz ")).toBe("Juan Dela Cruz");
  });
  it.each([null, "", "jdcruz.student", "Juan", "Juan 2"])("falls back to manual entry for %o", (name) => {
    expect(verifiedGoogleName(name)).toBeNull();
  });
});
