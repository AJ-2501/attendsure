import { ok, fail, handle } from "@/lib/api";
import { requirePermission } from "@/lib/auth/session";
import { lookupSchema } from "@/lib/schemas";
import { findRegistration, scannerIdentity } from "@/lib/services/registrations";
import { checkRateLimit } from "@/lib/rate-limit";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";

export const GET = handle("participants-lookup", async (req: NextRequest) => {
  const staff = await requirePermission("participants.view");
  if (!(await checkRateLimit("lookup", staff.profileId, false))) return fail(429, "RATE_LIMITED", "Too many lookups. Please slow down.");
  const { searchParams } = new URL(req.url);
  const parsed = lookupSchema.safeParse({
    eventId: searchParams.get("eventId") ?? "",
    query: searchParams.get("q") ?? "",
  });
  if (!parsed.success) {
    return fail(422, "VALIDATION_ERROR", "Please check the lookup parameters.", parsed.error.flatten().fieldErrors as Record<string, string[]>);
  }

  const reg = await findRegistration(parsed.data.eventId, parsed.data.query);
  if (!reg) return fail(404, "NOT_FOUND", "No registration found matching that query.");

  // Name + masked student ID only: this answers any 10-digit ID, so it must not echo full identities back.
  const identity = scannerIdentity(reg);

  const embedded = reg.attendance_records as typeof reg.attendance_records | (typeof reg.attendance_records)[];
  const att = Array.isArray(embedded) ? embedded[0] : embedded;

  return ok({
    attendance: { timeInAt: att?.time_in_at ?? null, timeOutAt: att?.time_out_at ?? null },
    registrationId: reg.id,
    referenceCode: reg.reference_code,
    section: reg.section,
    status: reg.registration_status,
    identity,
  });
});
