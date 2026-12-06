import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventParsed } from "@/lib/schemas";
import { makeFakeDb, type DbCall } from "./helpers/fake-db";

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";
const NOW = Date.parse("2026-12-06T08:00:00.000Z");

let failOn: ((call: DbCall) => boolean) | null = null;
/** The event's pass settings before the edit (null: the read found nothing). */
let before: Record<string, unknown> | null = null;
const fake = makeFakeDb((call) => {
  if (failOn?.(call)) return { error: { message: "boom" } };
  if (call.table !== "events") return {};
  return call.op === "select" ? { data: before } : { data: { id: EVENT } };
});
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }));

const { updateEvent } = await import("@/lib/services/events");

function parsed(patch: Partial<EventParsed> = {}): EventParsed {
  return {
    name: "Pinning Ceremony",
    status: "published",
    timeInOpensAt: "2026-12-06T09:00:00.000Z",
    timeInClosesAt: "2026-12-06T10:00:00.000Z",
    timeInQrTtlMinutes: 15,
    timeOutQrTtlMinutes: 10,
    ...patch,
  } as EventParsed;
}

const credentialUpdate = (action: "time_in" | "time_out") =>
  fake.calls.find((c) => c.table === "qr_credentials" && c.op === "update" && c.filters.some(([n, col, v]) => n === "eq" && col === "action" && v === action));

describe("updateEvent: unused QR passes follow the edited event", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    fake.calls.length = 0;
    failOn = null;
    before = null;
  });
  afterEach(() => vi.useRealTimers());

  it("re-derives unused time-in passes from the new opening time and validity", async () => {
    await updateEvent(EVENT, parsed(), "staff1");
    const call = credentialUpdate("time_in")!;
    // Opens at 09:00 (after now): valid 09:00 + 15 min.
    expect(call.payload).toEqual({ expires_at: "2026-12-06T09:15:00.000Z" });
    expect(call.filters).toEqual([
      ["eq", "event_id", EVENT],
      ["eq", "action", "time_in"],
      ["is", "used_at", null],
      ["is", "revoked_at", null],
    ]);
  });

  it("counts from now once time-in has already opened (no stale ~600-minute window)", async () => {
    await updateEvent(EVENT, parsed({ timeInOpensAt: "2026-12-05T22:00:00.000Z" }), "staff1");
    expect(credentialUpdate("time_in")!.payload).toEqual({ expires_at: "2026-12-06T08:15:00.000Z" });
  });

  it("only shortens unused time-out passes that outlive the new validity", async () => {
    await updateEvent(EVENT, parsed({ timeOutQrTtlMinutes: 5 }), "staff1");
    const call = credentialUpdate("time_out")!;
    expect(call.payload).toEqual({ expires_at: "2026-12-06T08:05:00.000Z" });
    expect(call.filters).toEqual([
      ["eq", "event_id", EVENT],
      ["eq", "action", "time_out"],
      ["is", "used_at", null],
      ["is", "revoked_at", null],
      ["gt", "expires_at", "2026-12-06T08:05:00.000Z"],
    ]);
  });

  it("updates the event before touching its passes, and still writes the audit log", async () => {
    await updateEvent(EVENT, parsed(), "staff1");
    const eventUpdate = fake.calls.findIndex((c) => c.table === "events" && c.op === "update");
    const firstPassWrite = fake.calls.findIndex((c) => c.table === "qr_credentials");
    expect(eventUpdate).toBeGreaterThanOrEqual(0);
    expect(eventUpdate).toBeLessThan(firstPassWrite);
    expect(fake.calls.some((c) => c.table === "attendance_audit_logs" && c.op === "insert")).toBe(true);
  });

  it("surfaces a failed pass sync instead of reporting the save as clean", async () => {
    failOn = (c) => c.table === "qr_credentials";
    await expect(updateEvent(EVENT, parsed(), "staff1")).rejects.toMatchObject({ message: "boom" });
  });

  it("leaves passes alone when the event update itself fails", async () => {
    failOn = (c) => c.table === "events";
    await expect(updateEvent(EVENT, parsed(), "staff1")).rejects.toMatchObject({ message: "boom" });
    expect(fake.calls.some((c) => c.table === "qr_credentials")).toBe(false);
  });

  it("leaves passes alone when the edit doesn't change the pass settings (e.g. only the description)", async () => {
    before = { time_in_opens_at: "2026-12-06T09:00:00+00:00", time_in_qr_ttl_seconds: 900, time_out_qr_ttl_seconds: 600 };
    await updateEvent(EVENT, parsed(), "staff1");
    expect(fake.calls.some((c) => c.table === "qr_credentials")).toBe(false);
    expect(fake.calls.some((c) => c.table === "attendance_audit_logs" && c.op === "insert")).toBe(true);
  });

  it("re-syncs time-in passes when only the validity changes", async () => {
    before = { time_in_opens_at: "2026-12-06T09:00:00+00:00", time_in_qr_ttl_seconds: 600, time_out_qr_ttl_seconds: 600 };
    await updateEvent(EVENT, parsed(), "staff1");
    expect(credentialUpdate("time_in")!.payload).toEqual({ expires_at: "2026-12-06T09:15:00.000Z" });
    expect(credentialUpdate("time_out")).toBeUndefined();
  });
});
