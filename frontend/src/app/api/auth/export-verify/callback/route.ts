import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { requirePermission } from "@/lib/auth/session";
import { exportVerifyEnv } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/server";
import { log } from "@/lib/logger";
import {
  ACCESS_CODE_TTL_MS,
  canDeliverAccessCode,
  checkExportEmail,
  cookieOptions,
  DEFAULT_EXPORT_RETURN,
  EXPORT_OAUTH_COOKIE,
  EXPORT_OAUTH_PATH,
  EXPORT_VERIFIER_COOKIE,
  EXPORT_VERIFIER_PATH,
  exportCallbackUrl,
  exportReturnTo,
  GOOGLE_TOKEN_URL,
  GOOGLE_USERINFO_URL,
  hashAccessCode,
  newAccessCode,
  openCookie,
  sealCookie,
  sendAccessCodeEmail,
  VERIFIER_TTL_SECONDS,
  verifiedNameFrom,
  withExportOutcome,
  type ExportOAuthState,
  type ExportVerifier,
} from "@/lib/auth/export-verify";

export const runtime = "nodejs";

const sameString = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Google's return point for export verification. Checks the CSRF state and that the same staff member is
 * still signed in, exchanges the code (PKCE) for the verified @ua.edu.ph identity, then stores the SHA-256
 * of a fresh single-use access code and emails the code to that inbox. The verifier cookie names the code's
 * row; the export itself still needs the code, so the cookie alone exports nothing.
 */
export const GET = handle("export-verify-callback", async (req: NextRequest) => {
  const staff = await requirePermission("records.decrypt");
  const saved = openCookie<ExportOAuthState>("export-oauth", req.cookies.get(EXPORT_OAUTH_COOKIE)?.value);
  const returnTo = saved ? exportReturnTo(saved.returnTo) : DEFAULT_EXPORT_RETURN;

  // The OAuth cookie is single-use: it is cleared on every outcome.
  const redirect = (path: string) => {
    const res = NextResponse.redirect(new URL(path, req.url), 303);
    res.cookies.set(EXPORT_OAUTH_COOKIE, "", cookieOptions(EXPORT_OAUTH_PATH, 0));
    res.headers.set("Cache-Control", "no-store");
    return res;
  };
  const back = (reason: string) => redirect(withExportOutcome(returnTo, { exportVerify: "error", reason }));

  const sp = req.nextUrl.searchParams;
  const state = sp.get("state");
  if (!saved || !state || !sameString(state, saved.state) || saved.staffProfileId !== staff.profileId) return back("state");
  if (sp.get("error")) return back(sp.get("error") === "access_denied" ? "cancelled" : "oauth");
  const code = sp.get("code");
  if (!code) return back("oauth");

  const cfg = exportVerifyEnv();
  if (!cfg.googleClientId || !cfg.googleClientSecret) return back("unavailable");
  if (!canDeliverAccessCode()) return back("email");

  // Authorization code (+ PKCE verifier) -> access token -> Google's verified identity.
  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.googleClientId,
      client_secret: cfg.googleClientSecret,
      redirect_uri: exportCallbackUrl(req.nextUrl.origin),
      grant_type: "authorization_code",
      code_verifier: saved.codeVerifier,
    }),
    cache: "no-store",
  });
  const token = tokenRes.ok ? ((await tokenRes.json().catch(() => null)) as { access_token?: unknown } | null) : null;
  if (typeof token?.access_token !== "string") {
    log.warn("export_verify_token_failed", { status: tokenRes.status });
    return back("oauth");
  }
  const infoRes = await fetch(GOOGLE_USERINFO_URL, { headers: { Authorization: `Bearer ${token.access_token}` }, cache: "no-store" });
  const info = infoRes.ok ? ((await infoRes.json().catch(() => null)) as { email?: unknown; email_verified?: unknown; name?: unknown } | null) : null;
  if (!info) {
    log.warn("export_verify_userinfo_failed", { status: infoRes.status });
    return back("oauth");
  }
  const check = checkExportEmail(info.email, info.email_verified, cfg.allowStudentEmails, cfg.allowedEmails);
  if (check !== "ok") return back(check);
  const verifiedEmail = (info.email as string).trim().toLowerCase();
  const verifiedName = verifiedNameFrom(info.name, verifiedEmail);

  const accessCode = newAccessCode();
  const { data: row, error } = await createAdminClient()
    .from("export_verification_codes")
    .insert({
      staff_profile_id: staff.profileId,
      verified_email: verifiedEmail,
      verified_name: verifiedName,
      code_hash: hashAccessCode(accessCode),
      expires_at: new Date(Date.now() + ACCESS_CODE_TTL_MS).toISOString(),
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !row) {
    log.error("export_verify_store_failed", { message: error?.message });
    return back("unavailable");
  }
  if ((await sendAccessCodeEmail(verifiedEmail, verifiedName, accessCode)) === "unavailable") return back("email");

  const res = redirect(withExportOutcome(returnTo, { exportVerify: "sent" }));
  const verifier: Omit<ExportVerifier, "exp"> = { verificationId: row.id, staffProfileId: staff.profileId, verifiedEmail, verifiedName };
  res.cookies.set(EXPORT_VERIFIER_COOKIE, sealCookie("export-verifier", verifier, VERIFIER_TTL_SECONDS), cookieOptions(EXPORT_VERIFIER_PATH, VERIFIER_TTL_SECONDS));
  return res;
});
