import { beforeEach, describe, expect, it, vi } from "vitest";

const getClaims = vi.fn();
const getSessionProfile = vi.fn();
const getAuthDisplayName = vi.fn();
const completeStudentRegistration = vi.fn(async () => ({ ok: true }));

describe("getAuthDisplayName", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doMock("next/headers", () => ({ headers: async () => new Headers() }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims } }), createAdminClient: vi.fn() }));
  });

  it.each([
    [{ display_name: "Juan Dela Cruz", full_name: "Other" }, "Juan Dela Cruz"],
    [{ full_name: "Maria Clara Santos", name: "Other" }, "Maria Clara Santos"],
    [{ name: "Ana Reyes" }, "Ana Reyes"],
    [{ full_name: "  " }, null],
    [{}, null],
  ])("reads the name from auth metadata %o", async (meta, expected) => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", user_metadata: meta } }, error: null });
    const { getAuthDisplayName: read } = await import("@/lib/auth/session");
    expect(await read()).toBe(expected);
  });

  it("returns null when there is no verified session", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    const { getAuthDisplayName: read } = await import("@/lib/auth/session");
    expect(await read()).toBeNull();
  });
});

describe("onboarding uses the Google name from auth, not profiles.display_name", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doMock("@/lib/auth/session", () => ({ getSessionProfile, getAuthDisplayName, sessionProfileRow: () => null }));
    vi.doMock("@/lib/services/events", () => ({ getEventById: vi.fn() }));
    vi.doMock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => true) }));
    vi.doMock("@/lib/services/students", () => ({ completeStudentRegistration, registerFromProfile: vi.fn() }));
  });

  const input = { fullName: "Typed In Name", studentId: "2020001234", department: "College of Nursing", section: "BSN-1A", consent: true };

  it("saves the auth-metadata name, ignoring the stored display name and the submitted one", async () => {
    getSessionProfile.mockResolvedValue({ profileId: "p1", role: "student", email: "jdcruz.student@ua.edu.ph", displayName: null, profileComplete: false });
    getAuthDisplayName.mockResolvedValue("JUAN dela cruz");
    const { completeOnboardingAction } = await import("@/app/(auth)/student/onboarding/actions");
    await expect(completeOnboardingAction(input)).resolves.toEqual({ ok: true, redirectTo: "/me?welcome=1" });
    expect(completeStudentRegistration).toHaveBeenCalledWith("p1", expect.objectContaining({ fullName: "Juan Dela Cruz" }), { nameSource: "google" }, undefined);
  });

  it("falls back to the typed name when Google gives no usable full name", async () => {
    getSessionProfile.mockResolvedValue({ profileId: "p1", role: "student", email: "jdcruz.student@ua.edu.ph", displayName: null, profileComplete: false });
    getAuthDisplayName.mockResolvedValue(null);
    const { completeOnboardingAction } = await import("@/app/(auth)/student/onboarding/actions");
    await completeOnboardingAction(input);
    expect(completeStudentRegistration).toHaveBeenCalledWith("p1", expect.objectContaining({ fullName: "Typed In Name" }), { nameSource: "manual" }, undefined);
  });
});
