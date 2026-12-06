import type { NextRequest } from "next/server";
import { fail, handle } from "@/lib/api";
import { requirePermission } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { auditFilters, exportCsvSchema, filterSlug } from "@/lib/participant-filters";
import { exportAttendanceCsv } from "@/lib/services/attendance";
import { getEventById } from "@/lib/services/events";
import { createAdminClient } from "@/lib/supabase/server";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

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

/**
 * Attendance CSV with DECRYPTED names and student IDs. POST only (never a link that a crawler, prefetch
 * or browser history could replay), `records.decrypt` permission, rate-limited, and attributed to the
 * person at the keyboard with a reason. The audit entry is written first: if it can't be recorded,
 * nothing is decrypted (fail closed).
 */
export const POST = handle("export-csv", async (req: NextRequest) => {
  const staff = await requirePermission("records.decrypt");
  // filters arrive normalized (unknown values dropped), exactly as the Participants list applies them.
  // Validated before the rate limit, so a mistyped name or reason doesn't use up an export.
  const { eventId, reason, decryptedBy, filters } = exportCsvSchema.parse(await req.json());
  if (!(await checkRateLimit("export", staff.profileId, false))) {
    return fail(429, "RATE_LIMITED", "Too many exports. Wait a few minutes and try again.");
  }
  const event = await getEventById(eventId);
  if (!event) return fail(404, "EVENT_NOT_FOUND", "That event no longer exists.");

  const { error } = await createAdminClient().from("attendance_audit_logs").insert({
    event_id: eventId,
    actor_user_id: staff.profileId,
    action: "report.export_csv",
    reason,
    // The signed-in account is actor_user_id; decrypted_by is the person at the keyboard (admin accounts may be shared).
    metadata: { decrypted_by: decryptedBy, reason, filters: auditFilters(filters) },
  });
  if (error) {
    log.error("export_audit_failed", { message: error.message });
    return fail(503, "AUDIT_UNAVAILABLE", "Export is unavailable because the access could not be logged. Try again shortly.");
  }

  const { csv, rowCount } = await exportAttendanceCsv(eventId, filters);
  const date = new Date().toISOString().slice(0, 10);
  const scope = filterSlug(filters);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="attendance-${fileSlug(event.name)}${scope ? `-${scope}` : ""}-${date}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Row-Count": String(rowCount),
    },
  });
});
