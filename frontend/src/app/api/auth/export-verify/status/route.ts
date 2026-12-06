import type { NextRequest } from "next/server";
import { handle, ok } from "@/lib/api";
import { requirePermission } from "@/lib/auth/session";
import { EXPORT_VERIFIER_COOKIE, readExportVerifier } from "@/lib/auth/export-verify";

export const runtime = "nodejs";

/** Whether this staff member has a live Google verification for an export (the cookie itself is HttpOnly). */
export const GET = handle("export-verify-status", async (req: NextRequest) => {
  const staff = await requirePermission("records.decrypt");
  const v = readExportVerifier(req.cookies.get(EXPORT_VERIFIER_COOKIE)?.value, staff.profileId);
  return ok(
    v
      ? { verified: true as const, verifiedEmail: v.verifiedEmail, verifiedName: v.verifiedName, expiresAt: new Date(v.exp).toISOString() }
      : { verified: false as const },
  );
});
