"use server";
import { getAuthDisplayName, getSessionProfile, sessionProfileRow } from "@/lib/auth/session";
import { isStaffRole } from "@/lib/auth/permissions";
import { checkRateLimit } from "@/lib/rate-limit";
import { safeNext } from "@/lib/safe-next";
import { activeSections, buildStudentDetailsSchema, resolveLegacyDepartment, verifiedGoogleName } from "@/lib/schemas";
import { getSectionCatalog } from "@/lib/services/sections";
import { completeStudentRegistration, registerFromProfile } from "@/lib/services/students";
import { getEventById } from "@/lib/services/events";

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
  // The event to register for loads in the same batch (read-only; nothing is written before the rate limit).
  const [allowed, authName, event, catalog] = await Promise.all([
    checkRateLimit("onboarding", session.profileId, true),
    getAuthDisplayName(),
    eventId ? getEventById(eventId) : null,
    getSectionCatalog(),
  ]);
  if (!allowed) return { ok: false, message: "Too many attempts. Please wait 15 minutes and try again." };

  const googleName = verifiedGoogleName(authName);
  const parsed = buildStudentDetailsSchema(activeSections(catalog)).safeParse(resolveLegacyDepartment({ ...input, fullName: googleName ?? input.fullName }, catalog));
  if (!parsed.success) {
    return { ok: false, message: "Please check the highlighted fields.", fields: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }

  // Registering for the event needs the saved details, so it runs right after the save, alongside the audit
  // write, using the details just validated (no re-read of the profile).
  const saved = await completeStudentRegistration(
    session.profileId,
    parsed.data,
    { nameSource: googleName ? "google" : "manual", currentDigest: sessionProfileRow(session)?.student_id_digest },
    eventId ? () => registerFromProfile(session.profileId, session.email, eventId, { profile: parsed.data, event }) : undefined,
  );
  if (!saved.ok) return { ok: false, message: saved.fields.form?.[0] ?? "Please check the highlighted fields.", fields: saved.fields };

  const reg = saved.afterSave;
  if (reg) {
    return { ok: true, redirectTo: reg.ok ? `/me?registered=${encodeURIComponent(reg.referenceCode)}` : `/me?regError=${encodeURIComponent(reg.message)}` };
  }
  return { ok: true, redirectTo: next ?? "/me?welcome=1" };
}
