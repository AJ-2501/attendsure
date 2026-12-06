"use server";
import { getAuthDisplayName, getSessionProfile } from "@/lib/auth/session";
import { isStaffRole } from "@/lib/auth/permissions";
import { checkRateLimit } from "@/lib/rate-limit";
import { safeNext } from "@/lib/safe-next";
import { resolveLegacyDepartment, studentDetailsSchema, verifiedGoogleName } from "@/lib/schemas";
import { completeStudentRegistration, registerFromProfile } from "@/lib/services/students";

export type OnboardingResult =
  | { ok: true; redirectTo: string }
  | { ok: false; message: string; fields?: Record<string, string[]>; redirectTo?: string };

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Finish registration after the first Google sign-in: bind the student ID (once, permanently), save the
 * encrypted details with consent, then register for the event the student came for, if any.
 * The full name comes from the Google account and can't be overridden by the client.
 */
export async function completeOnboardingAction(raw: unknown): Promise<OnboardingResult> {
  const session = await getSessionProfile();
  if (!session) return { ok: false, message: "Your session expired. Sign in with Google again.", redirectTo: "/student/login" };
  if (isStaffRole(session.role)) return { ok: false, message: "Staff accounts can't register as students." };

  const input = (raw ?? {}) as Record<string, unknown>;
  const eventId = typeof input.eventId === "string" && UUID.test(input.eventId) ? input.eventId : null;
  const next = safeNext(typeof input.next === "string" ? input.next : null);
  // Already finished (e.g. a second tab): just continue.
  if (session.profileComplete) return { ok: true, redirectTo: eventId ? `/me?register=${eventId}` : (next ?? "/me") };

  // The name comes from the signed-in Google account itself (never a plaintext DB column); saved encrypted below.
  const [allowed, authName] = await Promise.all([checkRateLimit("onboarding", session.profileId, true), getAuthDisplayName()]);
  if (!allowed) return { ok: false, message: "Too many attempts. Please wait 15 minutes and try again." };

  const googleName = verifiedGoogleName(authName);
  const parsed = studentDetailsSchema.safeParse(resolveLegacyDepartment({ ...input, fullName: googleName ?? input.fullName }));
  if (!parsed.success) {
    return { ok: false, message: "Please check the highlighted fields.", fields: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }

  const saved = await completeStudentRegistration(session.profileId, parsed.data, { nameSource: googleName ? "google" : "manual" });
  if (!saved.ok) return { ok: false, message: saved.fields.form?.[0] ?? "Please check the highlighted fields.", fields: saved.fields };

  if (eventId) {
    const reg = await registerFromProfile(session.profileId, session.email, eventId);
    return { ok: true, redirectTo: reg.ok ? `/me?registered=${encodeURIComponent(reg.referenceCode)}` : `/me?regError=${encodeURIComponent(reg.message)}` };
  }
  return { ok: true, redirectTo: next ?? "/me?welcome=1" };
}
