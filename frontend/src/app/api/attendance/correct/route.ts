import { ok, fail, handle } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { requirePermission } from "@/lib/auth/session";
import { correctionSchema } from "@/lib/schemas";
import { correctAttendance } from "@/lib/services/attendance";
import { message } from "@/lib/messages";

export const runtime = "nodejs";

export const POST = handle("correct-attendance", async (req: Request) => {
  const staff = await requirePermission("attendance.correct");
  if (!(await checkRateLimit("manual", staff.profileId, false))) return fail(429, "RATE_LIMITED", "Too many corrections. Please slow down.");
  const body = correctionSchema.parse(await req.json());
  const result = await correctAttendance(body.registrationId, body.timeIn, body.timeOut, staff.profileId, body.reason);
  // A rejected correction is a client error, not a 200.
  if (!result.ok) return fail(result.code === "NOT_REGISTERED" ? 404 : 422, result.code, message(result.code));
  return ok({ code: result.code, message: message(result.code) });
});
