import { beforeEach, describe, expect, it, vi } from "vitest";
import { FIELD, tdesEncrypt } from "@/lib/crypto/tdes";
import { makeFakeDb } from "./helpers/fake-db";

const registerParticipant = vi.fn();
const selfIssueCredential = vi.fn();
const fake = makeFakeDb((c) =>
  c.table === "profiles" && c.op === "select"
    ? {
        data: {
          full_name_encrypted: tdesEncrypt("Juan Dela Cruz", FIELD.profileName),
          student_id_encrypted: tdesEncrypt("2020001234", FIELD.profileStudentId),
          section: "BSN-1A",
          year_level: "1st Year",
          department: "College of Nursing",
        },
      }
    : {},
);
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("@/lib/services/registrations", () => ({ registerParticipant }));
vi.mock("@/lib/services/credentials", () => ({ selfIssueCredential }));
vi.mock("@/lib/services/events", () => ({ listPublishedEvents: vi.fn(async () => []) }));

const { registerFromProfile } = await import("@/lib/services/students");
const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";

describe("registerFromProfile and the time-in pass", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.calls.length = 0;
    registerParticipant.mockResolvedValue({ ok: true, registrationId: "r1", studentIdDigest: "d", referenceCode: "SA-ABCD-EFGH" });
  });

  it("leaves the pass to register_participant (issuing again would replace it) and links the registration", async () => {
    await expect(registerFromProfile("p1", "jdcruz.student@ua.edu.ph", EVENT)).resolves.toEqual({ ok: true, referenceCode: "SA-ABCD-EFGH" });
    expect(selfIssueCredential).not.toHaveBeenCalled();
    expect(fake.calls.some((c) => c.table === "registrations" && c.op === "update")).toBe(true);
  });

  it("reports a failed registration without linking anything", async () => {
    registerParticipant.mockResolvedValue({ ok: false, code: "EVENT_FULL" });
    await expect(registerFromProfile("p1", null, EVENT)).resolves.toMatchObject({ ok: false, message: "This event is full." });
    expect(fake.calls.some((c) => c.table === "registrations" && c.op === "update")).toBe(false);
  });
});
