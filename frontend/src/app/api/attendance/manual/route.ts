import { ok, fail, handle } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { requirePermission } from "@/lib/auth/session";
import { manualAttendanceSchema } from "@/lib/schemas";
import { manualAttendance } from "@/lib/services/attendance";
import { message } from "@/lib/messages";
import { createAdminClient } from "@/lib/supabase/server";
import { scannerIdentity } from "@/lib/services/registrations";
import type { RegistrationRow } from "@/lib/types";

export const runtime = "nodejs";

export const POST = handle("manual-attendance", async (req: Request) => {
  const staff = await requirePermission("attendance.manual");
  if (!(await checkRateLimit("manual", staff.profileId, false))) return fail(429, "RATE_LIMITED", "Too many manual entries. Please slow down.");
  const body = manualAttendanceSchema.parse(await req.json());
  const result = await manualAttendance(body.registrationId, body.eventId, body.action, staff.profileId, body.reason, body.idempotencyKey);

  // Name + masked student ID only (the full ID is revealed only in the audited PDF export).
  let identity: { fullName: string; maskedStudentId: string } | null = null;
  if (result.registrationId) {
    const { data: reg } = await createAdminClient()
      .from("registrations")
      .select("participant_name_encrypted, student_id_encrypted")
      .eq("id", result.registrationId)
      .maybeSingle<Pick<RegistrationRow, "participant_name_encrypted" | "student_id_encrypted">>();
    if (reg) identity = scannerIdentity(reg);
  }

  return ok({
    code: result.code,
    accepted: result.code === "ACCEPTED",
    message: message(result.code),
    recordedAt: result.recordedAt,
    confirmationRef: result.confirmationRef,
    identity,
  });
});
