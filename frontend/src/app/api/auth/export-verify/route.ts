import { NextResponse, type NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requirePermission } from "@/lib/auth/session";
import { exportVerifyEnv } from "@/lib/env";
import { log } from "@/lib/logger";
import {
  canDeliverAccessCode,
  cookieOptions,
  EXPORT_EMAIL_DOMAIN,
  EXPORT_OAUTH_COOKIE,
  EXPORT_OAUTH_PATH,
  exportCallbackUrl,
  exportReturnTo,
  GOOGLE_AUTH_URL,
  newOAuthState,
  newPkce,
  OAUTH_TTL_SECONDS,
  sealCookie,
  withExportOutcome,
  type ExportOAuthState,
} from "@/lib/auth/export-verify";

export const runtime = "nodejs";

/**
 * Start verifying who is at the keyboard for a PDF export: a direct Google OAuth 2.0 + PKCE request for a
 * @ua.edu.ph account. This never touches Supabase Auth, so the admin stays signed in. CSRF state and the
 * PKCE verifier ride in a signed, HttpOnly, 10-minute cookie bound to this staff member.
 */
export const GET = handle("export-verify-start", async (req: NextRequest) => {
  const staff = await requirePermission("records.decrypt");
  const returnTo = exportReturnTo(req.nextUrl.searchParams.get("returnTo"));
  const back = (reason: string) => NextResponse.redirect(new URL(withExportOutcome(returnTo, { exportVerify: "error", reason }), req.url), 303);

  const cfg = exportVerifyEnv();
  if (!cfg.googleClientId || !cfg.googleClientSecret) {
    log.error("export_verify_misconfigured", { missing: "google_oauth_client" });
    return back("unavailable");
  }
  // Fail closed before sending anyone to Google when the code could never be delivered.
  if (!canDeliverAccessCode()) {
    log.error("export_verify_misconfigured", { missing: "resend" });
    return back("email");
  }

  const state = newOAuthState();
  const { codeVerifier, codeChallenge } = newPkce();
  const google = new URL(GOOGLE_AUTH_URL);
  google.search = new URLSearchParams({
    client_id: cfg.googleClientId,
    redirect_uri: exportCallbackUrl(req.nextUrl.origin),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    hd: EXPORT_EMAIL_DOMAIN,
    prompt: "select_account",
  }).toString();

  const res = NextResponse.redirect(google, 303);
  const saved: ExportOAuthState = { state, codeVerifier, returnTo, staffProfileId: staff.profileId };
  res.cookies.set(EXPORT_OAUTH_COOKIE, sealCookie("export-oauth", saved, OAUTH_TTL_SECONDS), cookieOptions(EXPORT_OAUTH_PATH, OAUTH_TTL_SECONDS));
  res.headers.set("Cache-Control", "no-store");
  return res;
});
