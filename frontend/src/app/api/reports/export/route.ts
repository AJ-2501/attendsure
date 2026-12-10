import { NextResponse, type NextRequest } from "next/server";
import { fail, handle } from "@/lib/api";
import { requirePermission } from "@/lib/auth/session";
import {
  accessCodeMatches,
  cookieOptions,
  EXPORT_VERIFIER_COOKIE,
  EXPORT_VERIFIER_PATH,
  MAX_CODE_ATTEMPTS,
  readExportVerifier,
} from "@/lib/auth/export-verify";
import { checkRateLimit } from "@/lib/rate-limit";
import { auditFilters, exportPdfSchema, filterSlug, normalizeParticipantFilters } from "@/lib/participant-filters";
import { getSectionCatalog } from "@/lib/services/sections";
import { countExportRows, exportAttendancePdf } from "@/lib/services/attendance";
import { getEventById } from "@/lib/services/events";
import { createAdminClient } from "@/lib/supabase/server";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

type CodeRow = {
  id: string;
  verified_email: string;
  verified_name: string;
  code_hash: string;
  attempts: number;
  expires_at: string;
  used_at: string | null;
};

/** "Nursing Week 2026!" → "nursing-week-2026" (ASCII only, safe in a Content-Disposition header). */
function fileSlug(name: string) {
  return (
    name
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, "-")
      .slice(0, 60) || "event"
  );
}

/** A failure that also ends the verification, so the dialog asks for a fresh Google sign-in. */
function failAndReset(status: number, code: string, message: string) {
  const res = fail(status, code, message);
  res.cookies.set(EXPORT_VERIFIER_COOKIE, "", cookieOptions(EXPORT_VERIFIER_PATH, 0));
  return res;
}

/**
 * Attendance PDF with DECRYPTED names and student IDs. POST only (never a link that a crawler, prefetch or
 * browser history could replay), `records.decrypt` permission, rate-limited, and attributed to a verified
 * @ua.edu.ph Google account: the signed verifier cookie from /api/auth/export-verify/callback plus the
 * single-use access code emailed to that inbox. The code is claimed and the audit entry written before
 * anything is decrypted; if either fails, nothing is exported (fail closed).
 */
export const POST = handle("export-pdf", async (req: NextRequest) => {
  const staff = await requirePermission("records.decrypt");
  // filters arrive normalized (unknown values dropped), exactly as the Participants list applies them.
  // Validated before the rate limit, so a mistyped reason doesn't use up an export; every code guess does.
  const [body, catalog] = await Promise.all([req.json(), getSectionCatalog()]);
  const { eventId, accessCode, reason, filters: rawFilters } = exportPdfSchema.parse(body);
  const filters = normalizeParticipantFilters(catalog, rawFilters);
  if (!(await checkRateLimit("export", staff.profileId, false))) {
    return fail(429, "RATE_LIMITED", "Too many exports. Wait a few minutes and try again.");
  }
  const verifier = readExportVerifier(req.cookies.get(EXPORT_VERIFIER_COOKIE)?.value, staff.profileId);
  if (!verifier) {
    return failAndReset(401, "VERIFICATION_REQUIRED", "Verify with your @ua.edu.ph Google account to get an access code.");
  }

  const db = createAdminClient();
  const [event, { data: row, error: readError }] = await Promise.all([
    getEventById(eventId),
    db
      .from("export_verification_codes")
      .select("id, verified_email, verified_name, code_hash, attempts, expires_at, used_at")
      .eq("id", verifier.verificationId)
      .eq("staff_profile_id", staff.profileId)
      .maybeSingle<CodeRow>(),
  ]);
  if (readError) {
    log.error("export_code_read_failed", { message: readError.message });
    return fail(503, "VERIFICATION_UNAVAILABLE", "Export is unavailable right now. Try again shortly.");
  }
  if (!event) return fail(404, "EVENT_NOT_FOUND", "That event no longer exists.");
  if (!row || row.verified_email !== verifier.verifiedEmail) {
    return failAndReset(401, "VERIFICATION_REQUIRED", "Verify with your @ua.edu.ph Google account to get an access code.");
  }
  if (row.used_at !== null) return failAndReset(401, "ACCESS_CODE_USED", "That access code was already used. Verify again to get a new one.");
  if (Date.parse(row.expires_at) <= Date.now()) return failAndReset(401, "ACCESS_CODE_EXPIRED", "That access code has expired. Verify again to get a new one.");
  if (row.attempts >= MAX_CODE_ATTEMPTS) {
    return failAndReset(401, "ACCESS_CODE_LOCKED", "Too many wrong codes. Verify again to get a new one.");
  }

  if (!accessCodeMatches(accessCode, row.code_hash)) {
    const attempts = row.attempts + 1;
    const { error } = await db.from("export_verification_codes").update({ attempts }).eq("id", row.id);
    if (error) log.error("export_code_attempt_not_recorded", { message: error.message });
    if (attempts >= MAX_CODE_ATTEMPTS) {
      return failAndReset(401, "ACCESS_CODE_LOCKED", "Too many wrong codes. Verify again to get a new one.");
    }
    const left = MAX_CODE_ATTEMPTS - attempts;
    return fail(401, "INVALID_ACCESS_CODE", "That access code is incorrect.", {
      accessCode: [`That code doesn't match the one we emailed. ${left} attempt${left === 1 ? "" : "s"} left.`],
    });
  }

  // Single use: only one request can flip used_at from null, even if two arrive at once. The row count for the
  // audit entry is read alongside (a count only: nothing is decrypted before the entry is written).
  const [{ data: claimed, error: claimError }, rowCount] = await Promise.all([
    db
      .from("export_verification_codes")
      .update({ used_at: new Date().toISOString() })
      .eq("id", row.id)
      .is("used_at", null)
      .select("id")
      .maybeSingle<{ id: string }>(),
    countExportRows(eventId, filters),
  ]);
  if (claimError) {
    log.error("export_code_claim_failed", { message: claimError.message });
    return fail(503, "VERIFICATION_UNAVAILABLE", "Export is unavailable right now. Try again shortly.");
  }
  if (!claimed) return failAndReset(401, "ACCESS_CODE_USED", "That access code was already used. Verify again to get a new one.");

  const { error } = await db.from("attendance_audit_logs").insert({
    event_id: eventId,
    actor_user_id: staff.profileId,
    action: "report.export_pdf",
    reason,
    // The signed-in account is actor_user_id; the verified Google identity is the person at the keyboard.
    metadata: {
      verified_email: row.verified_email,
      verified_name: row.verified_name,
      format: "pdf",
      filters: auditFilters(filters),
      row_count: rowCount,
    },
  });
  if (error) {
    log.error("export_audit_failed", { message: error.message });
    return failAndReset(503, "AUDIT_UNAVAILABLE", "Export is unavailable because the access could not be logged. Try again shortly.");
  }

  const { pdf, rowCount: exportedRows } = await exportAttendancePdf(eventId, filters, {
    verifiedEmail: row.verified_email,
    verifiedName: row.verified_name,
    reason,
  });
  const date = new Date().toISOString().slice(0, 10);
  const scope = filterSlug(filters);
  const res = new NextResponse(pdf as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="attendance-${fileSlug(event.name)}${scope ? `-${scope}` : ""}-${date}.pdf"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Row-Count": String(exportedRows),
    },
  });
  // The verification was for this one export.
  res.cookies.set(EXPORT_VERIFIER_COOKIE, "", cookieOptions(EXPORT_VERIFIER_PATH, 0));
  return res;
});
