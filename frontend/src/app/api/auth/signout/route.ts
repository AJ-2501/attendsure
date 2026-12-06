import type { NextRequest } from "next/server";
import { fail, handle, ok } from "@/lib/api";
import { createClient } from "@/lib/supabase/server";
import { cookieOptions, EXPORT_OAUTH_COOKIE, EXPORT_OAUTH_PATH, EXPORT_VERIFIER_COOKIE, EXPORT_VERIFIER_PATH } from "@/lib/auth/export-verify";

export const runtime = "nodejs";

/**
 * Server half of sign-out: revoke the Supabase session and expire every `sb-*` auth cookie
 * (including chunked `.0`/`.1` ones) on the response, so no stale session survives server-side
 * even if the browser's own signOut() failed or ran offline. The PDF export verification (the
 * verified Google email and its access code) ends with the session too, so the next sign-in starts
 * from "Verify with @ua.edu.ph Google" again.
 */
export const POST = handle("auth-signout", async (req: NextRequest) => {
  // Only this site's own pages may sign a visitor out (blocks cross-site forced logout).
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return fail(403, "FORBIDDEN", "Cross-origin sign-out is not allowed.");

  const supabase = await createClient();
  // The browser revokes the session in parallel, so this may already be gone: that's fine.
  await supabase.auth.signOut().catch(() => undefined);

  const res = ok({ signedOut: true });
  for (const { name } of req.cookies.getAll()) {
    if (name.startsWith("sb-")) res.cookies.set(name, "", { path: "/", maxAge: 0, expires: new Date(0) });
  }
  // Expired unconditionally: they are path-scoped (and HttpOnly), so this request may not carry them.
  res.cookies.set(EXPORT_VERIFIER_COOKIE, "", cookieOptions(EXPORT_VERIFIER_PATH, 0));
  res.cookies.set(EXPORT_OAUTH_COOKIE, "", cookieOptions(EXPORT_OAUTH_PATH, 0));
  return res;
});
