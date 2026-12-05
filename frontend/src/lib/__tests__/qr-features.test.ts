import { describe, it, expect } from "vitest";
import { getQrDataUrl } from "../qr-cache";
import { normalizeReferenceCode, eventSchema } from "../schemas";

const omit = <T extends object, K extends keyof T>(o: T, ...keys: K[]) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k as K))) as Omit<T, K>;

describe("QR Cache and Pre-warming", () => {
  it("generates a valid QR data URL and serves from cache on second call", async () => {
    const token = "TEST_TOKEN_1234567890";
    const url1 = await getQrDataUrl(token, { width: 300 });
    expect(url1).toMatch(/^data:image\/png;base64,/);

    const url2 = await getQrDataUrl(token, { width: 300 });
    // Same instance from cache
    expect(url1).toBe(url2);
  });
});

describe("Reference Code Normalization", () => {
  it("normalizes lowercase and whitespace", () => {
    expect(normalizeReferenceCode("sa-abcd-1234")).toBe("SA-ABCD-1234");
    expect(normalizeReferenceCode("  SA 9876 5432  ")).toBe("SA-9876-5432");
    expect(normalizeReferenceCode("abcd-1234")).toBe("SA-ABCD-1234");
  });
});

describe("Event Schema Validations", () => {
  const baseValidEvent = {
    name: "Nursing Clinical Orientation",
    description: "Orientation for 2nd year nursing students",
    venue: "Main Amphitheater",
    organizer: "College of Nursing and Pharmacy",
    timezone: "Asia/Manila",
    startsAt: "2026-11-01T08:00:00Z",
    endsAt: "2026-11-01T17:00:00Z",
    registrationOpensAt: "2026-10-25T08:00:00Z",
    registrationClosesAt: "2026-10-31T17:00:00Z",
    timeInOpensAt: "2026-11-01T07:30:00Z",
    timeInClosesAt: "2026-11-01T09:00:00Z",
    timeOutOpensAt: null,
    timeOutClosesAt: null,
    timeInQrTtlMinutes: 15,
    timeOutQrTtlMinutes: 15,
    capacity: 250,
    allowTimeIn: true,
    allowTimeOut: true,
    requireTimeOut: true,
    studentIdPattern: "^[0-9]{10}$",
    studentIdHint: "10 digits",
    requiredFields: { department: true, year_level: true, email: false },
    status: "published" as const,
  };

  it("accepts valid event with null timeout window", () => {
    expect(eventSchema.safeParse(baseValidEvent).success).toBe(true);
  });

  it("requires timeOutClosesAt when timeOutOpensAt is set", () => {
    const r = eventSchema.safeParse({
      ...baseValidEvent,
      timeOutOpensAt: "2026-11-01T15:00:00Z",
      timeOutClosesAt: null,
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/timeOutClosesAt/);
  });

  it("requires timeOutOpensAt when timeOutClosesAt is set", () => {
    const r = eventSchema.safeParse({
      ...baseValidEvent,
      timeOutOpensAt: null,
      timeOutClosesAt: "2026-11-01T18:00:00Z",
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/timeOutOpensAt/);
  });

  it("derives the event start and end from the attendance windows", () => {
    const withoutDates = omit(baseValidEvent, "startsAt", "endsAt");
    const noTimeOut = eventSchema.parse(withoutDates);
    expect(noTimeOut).toMatchObject({ startsAt: "2026-11-01T07:30:00Z", endsAt: "2026-11-01T09:00:00Z" });
    const withTimeOut = eventSchema.parse({ ...withoutDates, timeOutOpensAt: "2026-11-01T15:00:00Z", timeOutClosesAt: "2026-11-01T18:00:00Z" });
    expect(withTimeOut).toMatchObject({ startsAt: "2026-11-01T07:30:00Z", endsAt: "2026-11-01T18:00:00Z" });
  });

  it("ignores any submitted event start/end", () => {
    const r = eventSchema.parse({ ...baseValidEvent, startsAt: "2030-01-01T00:00:00Z", endsAt: "bogus" });
    expect(r).toMatchObject({ startsAt: baseValidEvent.timeInOpensAt, endsAt: baseValidEvent.timeInClosesAt });
  });

  it("always records time in, time out and requires time out", () => {
    const r = eventSchema.parse({ ...baseValidEvent, allowTimeIn: false, allowTimeOut: false, requireTimeOut: false });
    expect(r).toMatchObject({ allowTimeIn: true, allowTimeOut: true, requireTimeOut: true });
    const omitted = omit(baseValidEvent, "allowTimeIn", "allowTimeOut", "requireTimeOut");
    expect(eventSchema.parse(omitted)).toMatchObject({ allowTimeIn: true, allowTimeOut: true, requireTimeOut: true });
  });

  it("requires time-out to close after time-in opens (so the derived end is after the start)", () => {
    const r = eventSchema.safeParse({ ...baseValidEvent, timeOutOpensAt: "2026-11-01T06:00:00Z", timeOutClosesAt: "2026-11-01T07:00:00Z" });
    expect(r.success).toBe(false);
    expect(r.error?.flatten().fieldErrors.timeOutClosesAt?.[0]).toBe("Must be after time-in opens");
  });

  it("gives new events the standard registration rules when the form doesn't send them", () => {
    const r = eventSchema.parse(omit(baseValidEvent, "studentIdHint", "requiredFields"));
    expect(r.studentIdHint).toBe("e.g. 2020001234 (10 digits, no dash)");
    expect(r.requiredFields).toEqual({ department: true, year_level: true, email: true });
  });

  it("keeps an existing event's own registration rules when editing", () => {
    const r = eventSchema.parse({ ...baseValidEvent, requiredFields: { department: false, year_level: true } });
    expect(r.requiredFields).toEqual({ department: false, year_level: true, email: true });
    expect(r.studentIdHint).toBe("10 digits");
  });

  it("accepts properly configured time-out window", () => {
    const r = eventSchema.safeParse({
      ...baseValidEvent,
      timeOutOpensAt: "2026-11-01T15:00:00Z",
      timeOutClosesAt: "2026-11-01T18:00:00Z",
    });
    expect(r.success).toBe(true);
  });
});
