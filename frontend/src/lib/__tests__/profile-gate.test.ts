import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeDb } from "./helpers/fake-db";

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";

class Redirect extends Error {
  constructor(public url: string) {
    super(`redirect:${url}`);
  }
}

let profileRow: Record<string, unknown> | null = null;
const fake = makeFakeDb(() => ({ data: profileRow }));
const registerFromProfile = vi.fn();
const issueAttendancePass = vi.fn();
const reissuePassLink = vi.fn();
const claimRegistration = vi.fn();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Redirect(url);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "u1", email: "jdcruz.student@ua.edu.ph" } }, error: null }) } }),
  createAdminClient: () => fake.db,
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => true) }));
vi.mock("@/lib/services/students", () => ({
  registerFromProfile,
  issueAttendancePass,
  reissuePassLink,
  claimRegistration,
  updateStudentProfile: vi.fn(),
  getOwnStudentProfile: vi.fn(async () => null),
}));
vi.mock("@/lib/services/events", () => ({ getEventById: vi.fn(async () => null) }));

const { requireStudentPage, isProfileComplete } = await import("@/lib/auth/session");
const actions = await import("@/app/me/actions");

const INCOMPLETE = { id: "p1", role: "student", display_name: "Juan Dela Cruz", full_name_encrypted: null, student_id_encrypted: null, student_id_digest: null };
const COMPLETE = { ...INCOMPLETE, full_name_encrypted: "n", student_id_encrypted: "s", student_id_digest: "d" };

const redirectOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof Redirect) return e.url;
    throw e;
  }
  return null;
};

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

describe("incomplete-profile gate", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    [{ full_name_encrypted: null }],
    [{ student_id_encrypted: null }],
    [{ student_id_digest: null }],
  ])("treats a profile missing %o as incomplete", (patch) => {
    expect(isProfileComplete({ ...COMPLETE, ...patch })).toBe(false);
  });

  it("sends an incomplete student from /me to onboarding, keeping the event", async () => {
    profileRow = INCOMPLETE;
    expect(await redirectOf(requireStudentPage(EVENT))).toBe(`/student/onboarding?event=${EVENT}`);
  });

  it("lets a registered student through", async () => {
    profileRow = COMPLETE;
    await expect(requireStudentPage()).resolves.toMatchObject({ profileId: "p1", profileComplete: true });
  });

  it("blocks quick registration before onboarding", async () => {
    profileRow = INCOMPLETE;
    expect(await redirectOf(actions.quickRegisterAction(form({ eventId: EVENT })))).toBe(`/student/onboarding?event=${EVENT}`);
    expect(registerFromProfile).not.toHaveBeenCalled();
  });

  it("blocks QR passes and pass links before onboarding", async () => {
    profileRow = INCOMPLETE;
    expect(await redirectOf(actions.requestAttendancePass(crypto.randomUUID(), "time_in"))).toBe("/student/onboarding");
    expect(await redirectOf(actions.openPass(form({ registrationId: crypto.randomUUID() })))).toBe("/student/onboarding");
    expect(issueAttendancePass).not.toHaveBeenCalled();
    expect(reissuePassLink).not.toHaveBeenCalled();
  });

  it("blocks claiming registrations before onboarding", async () => {
    profileRow = INCOMPLETE;
    expect(await redirectOf(actions.claimAction(null, form({ studentId: "2020001234", referenceCode: "SA-ABCD-EFGH" })))).toBe("/student/onboarding");
    expect(claimRegistration).not.toHaveBeenCalled();
  });

  it("allows quick registration once registration is complete", async () => {
    profileRow = COMPLETE;
    registerFromProfile.mockResolvedValue({ ok: true, referenceCode: "SA-ABCD-EFGH" });
    expect(await redirectOf(actions.quickRegisterAction(form({ eventId: EVENT })))).toBe("/me?registered=SA-ABCD-EFGH");
  });
});
