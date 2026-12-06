import type { NextRequest } from "next/server";
import { fail, handle, ok } from "@/lib/api";
import { cookieOptions, EXPORT_VERIFIER_COOKIE, EXPORT_VERIFIER_PATH } from "@/lib/auth/export-verify";

export const runtime = "nodejs";

/** Forget the export verification (to switch Google accounts). The emailed code is useless without it. */
export const POST = handle("export-verify-clear", async (req: NextRequest) => {
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return fail(403, "FORBIDDEN", "Cross-origin requests are not allowed.");
  const res = ok({ cleared: true });
  res.cookies.set(EXPORT_VERIFIER_COOKIE, "", cookieOptions(EXPORT_VERIFIER_PATH, 0));
  return res;
});
