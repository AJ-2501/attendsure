import { describe, expect, it } from "vitest";
import { eventSchema } from "@/lib/schemas";

const valid = {
  name: "Nursing Week",
  venue: "Gym",
  timezone: "Asia/Manila",
  registrationOpensAt: "2026-10-25T08:00:00Z",
  registrationClosesAt: "2026-10-31T17:00:00Z",
  timeInOpensAt: "2026-11-01T07:30:00Z",
  timeInClosesAt: "2026-11-01T09:00:00Z",
  timeInQrTtlMinutes: 15,
  timeOutQrTtlMinutes: 15,
  capacity: 100,
  status: "draft",
};

const errorFields = (input: unknown) => {
  const r = eventSchema.safeParse(input);
  return r.success ? {} : (r.error.flatten().fieldErrors as Record<string, string[]>);
};

describe("event form validation reports every error at once", () => {
  it("shows time-order errors together with field errors (not only after the others are fixed)", () => {
    const fields = errorFields({
      ...valid,
      name: "",
      // A decimal fails the whole-number check, which used to stop the time-order checks from running at all.
      capacity: "1.5",
      registrationClosesAt: "2026-10-20T08:00:00Z", // before registration opens
      timeInClosesAt: "2026-11-01T07:00:00Z", // before time-in opens
      timeOutOpensAt: "2026-11-01T12:00:00Z",
      timeOutClosesAt: "2026-11-01T11:00:00Z", // before time-out opens
    });
    expect(Object.keys(fields).sort()).toEqual(["capacity", "name", "registrationClosesAt", "timeInClosesAt", "timeOutClosesAt"]);
    expect(fields.registrationClosesAt).toEqual(["Must be after registration opens"]);
    expect(fields.timeInClosesAt).toEqual(["Must be after time-in opens"]);
    expect(fields.timeOutClosesAt?.[0]).toBe("Must be after time-out opens");
  });

  it("still checks the time order when a number field isn't a number at all", () => {
    const fields = errorFields({ ...valid, timeInQrTtlMinutes: "abc", registrationClosesAt: "2026-10-20T08:00:00Z" });
    expect(fields.timeInQrTtlMinutes).toBeDefined();
    expect(fields.registrationClosesAt).toEqual(["Must be after registration opens"]);
  });

  it("doesn't compare a pair when one of its times is missing or invalid", () => {
    const fields = errorFields({ ...valid, registrationOpensAt: "", timeInClosesAt: "not a date" });
    expect(fields.registrationOpensAt).toEqual(["Invalid date/time"]);
    expect(fields.registrationClosesAt).toBeUndefined();
    expect(fields.timeInClosesAt).toEqual(["Invalid date/time"]);
  });

  it("still reports a half-filled time-out window alongside other errors", () => {
    const fields = errorFields({ ...valid, venue: "", timeOutOpensAt: "2026-11-01T12:00:00Z" });
    expect(fields.venue).toBeDefined();
    expect(fields.timeOutClosesAt).toEqual(["Select a time-out closing time"]);
  });

  it("accepts a valid event and derives its start and end", () => {
    const r = eventSchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toMatchObject({ startsAt: valid.timeInOpensAt, endsAt: valid.timeInClosesAt });
  });
});
