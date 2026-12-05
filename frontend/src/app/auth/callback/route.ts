import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { isStaffRole, type Role } from "@/lib/auth/permissions";
import { isProfileComplete, onboardingPath } from "@/lib/auth/session";
import { isGoogleEmailVerified } from "@/lib/auth/google";
import { STUDENT_EMAIL_REGEX } from "@/lib/schemas";
import { log } from "@/lib/logger";
import { safeNext } from "@/lib/safe-next";

export const runtime = "nodejs";

/**
 * Google OAuth return point — the single student entry (sign-in and registration). Exchanges the code
 * for a session, enforces the verified school-email rule server-side (Google's `hd` hint can be bypassed)
 * and keeps staff out. Registered students go to their dashboard; new ones stay signed in and finish
 * registration on /student/onboarding, keeping the event they came to register for.
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const next = safeNext(url.searchParams.get("next"));
  const eventId = next?.match(/^\/me\?register=([0-9a-f-]{36})$/i)?.[1] ?? null;

  // Errors go back to the sign-in page, keeping where the student was headed.
  const back = (error: string) => {
    const qs = new URLSearchParams({ error });
    if (next) qs.set("next", next);
    return NextResponse.redirect(new URL(`/student/login?${qs}`, request.url));
  };

  // Google returns ?error=access_denied when the student cancels the consent screen.
  const code = url.searchParams.get("code");
  if (!code) return back(url.searchParams.get("error") === "access_denied" ? "cancelled" : "oauth");

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) {
    log.warn("oauth_exchange_failed", { message: error?.message });
    return back("oauth");
  }
  const user = data.user;
  const db = createAdminClient();
  const { data: profile } = await db
    .from("profiles")
    .select("id, role, student_id_digest, full_name_encrypted, student_id_encrypted")
    .eq("auth_user_id", user.id)
    .maybeSingle<{ id: string; role: Role; student_id_digest: string | null; full_name_encrypted: string | null; student_id_encrypted: string | null }>();

  if (!profile || isStaffRole(profile.role)) {
    await supabase.auth.signOut();
    return back("not_student");
  }

  // Reject without leaving a stray account behind: a Google-only account this very sign-in just created is removed.
  const reject = async (error: string) => {
    await supabase.auth.signOut();
    const googleOnly = (user.identities ?? []).every((i) => i.provider === "google");
    const fresh = Date.now() - Date.parse(user.created_at) < 10 * 60_000;
    if (googleOnly && fresh && !profile.student_id_digest && !profile.full_name_encrypted) {
      await db.auth.admin.deleteUser(user.id).catch(() => undefined);
    }
    return back(error);
  };

  if (!STUDENT_EMAIL_REGEX.test(user.email ?? "")) return reject("domain");
  if (!isGoogleEmailVerified(user)) return reject("unverified");

  // New or unfinished account: stay signed in and complete registration (Student ID + consent) first.
  if (!isProfileComplete(profile)) {
    const dest = eventId || !next ? onboardingPath(eventId) : `/student/onboarding?next=${encodeURIComponent(next)}`;
    return NextResponse.redirect(new URL(dest, request.url));
  }
  // Registered: straight to the dashboard (it shows the event's one-tap Register when `next` carries one).
  return NextResponse.redirect(new URL(next ?? "/me", request.url));
}
