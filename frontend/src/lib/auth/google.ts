import type { User } from "@supabase/supabase-js";
import { STUDENT_EMAIL_EXAMPLE } from "@/lib/schemas";

/** Messages for `?error=` codes set by /auth/callback, shown on the student sign-in page. */
export const GOOGLE_AUTH_ERRORS: Record<string, string> = {
  cancelled: "Google sign-in was cancelled. Try again when you're ready.",
  domain: `Use your UA student Google account (e.g. ${STUDENT_EMAIL_EXAMPLE}). Personal Gmail accounts can't be used.`,
  unverified: "Google hasn't verified this email address yet. Use your verified UA student Google account.",
  not_student: "This account can't be used for student sign-in.",
  oauth: "Couldn't sign you in with Google. Please try again.",
};

export function googleAuthError(code: string | undefined | null): string | null {
  return code ? (GOOGLE_AUTH_ERRORS[code] ?? GOOGLE_AUTH_ERRORS.oauth) : null;
}

/** Google must vouch for the address: its `email_verified` claim, else Supabase's own confirmation. */
export function isGoogleEmailVerified(user: Pick<User, "email_confirmed_at" | "user_metadata">): boolean {
  const claim = user.user_metadata?.email_verified;
  if (claim === false) return false;
  return claim === true || Boolean(user.email_confirmed_at);
}
