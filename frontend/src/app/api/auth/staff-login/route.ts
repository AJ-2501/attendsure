import type { NextRequest } from "next/server";
import { clientIp, fail, handle, ok } from "@/lib/api";
import { isStaffRole, type Role } from "@/lib/auth/permissions";
import { INVALID_CREDENTIALS_MESSAGE, STAFF_LOGIN_RATE_LIMITED_MESSAGE, staffEmailFromUsername } from "@/lib/auth/staff-username";
import { log } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rate-limit";
import { signInSchema } from "@/lib/schemas";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/**
 * Staff (admin) sign-in. Runs on the server so attempts can be counted before Supabase Auth sees them:
 * 5 per 15 minutes per username (brute force on one account) and 10 per 15 minutes per IP (spraying many
 * usernames). Both fail closed: if the limiter can't be reached, nobody signs in. Every attempt counts,
 * including correct ones, so a locked-out account stays locked until the window passes.
 * Wrong password, unknown username and non-staff accounts all get the same 401, so responses can't reveal
 * which usernames exist or what role an account has. On success the session cookies are set on the response.
 */
export const POST = handle("auth-staff-login", async (req: NextRequest) => {
  // Only this site's own sign-in page may start a session (blocks cross-site login CSRF).
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return fail(403, "FORBIDDEN", "Cross-origin sign-in is not allowed.");

  // signInSchema normalizes the username (NFKC, trimmed, lowercase), so "Admin " and "admin" share one counter.
  const { username, password } = signInSchema.parse(await req.json());
  const ip = clientIp(req);

  const [userAllowed, ipAllowed] = await Promise.all([
    checkRateLimit("staffLoginUser", username, true),
    checkRateLimit("staffLoginIp", ip, true),
  ]);
  if (!userAllowed || !ipAllowed) {
    log.warn("staff_login_rate_limited", { ip });
    return fail(429, "RATE_LIMITED", STAFF_LOGIN_RATE_LIMITED_MESSAGE);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email: staffEmailFromUsername(username), password });
  const reject = async () => {
    // Drop any session the sign-in just created (its cookies are cleared on this response).
    await supabase.auth.signOut().catch(() => undefined);
    return fail(401, "INVALID_CREDENTIALS", INVALID_CREDENTIALS_MESSAGE);
  };
  if (error || !data.user) return reject();

  // The role comes from the database, never from the client.
  const { data: profile } = await createAdminClient()
    .from("profiles")
    .select("role")
    .eq("auth_user_id", data.user.id)
    .maybeSingle<{ role: Role }>();
  if (!profile || !isStaffRole(profile.role)) return reject();

  return ok({ ok: true });
});
