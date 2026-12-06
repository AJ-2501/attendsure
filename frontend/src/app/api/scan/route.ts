import { type NextRequest } from "next/server";
import { ok, fail, handle } from "@/lib/api";
import { scanRequestSchema } from "@/lib/schemas";
import { requirePermission } from "@/lib/auth/session";
import { describeCredential, processScan } from "@/lib/services/attendance";
import { checkRateLimit } from "@/lib/rate-limit";
import { ACTION_LABEL, message } from "@/lib/messages";
import { scannerIdentity } from "@/lib/services/registrations";
import { getEventById } from "@/lib/services/events";
import { formatInZone, timeOutWindow } from "@/lib/time";

export const runtime = "nodejs";

export const POST = handle("scan", async (req: NextRequest) => {
  // Reading the body never waits on the auth round trip.
  const [staff, rawBody] = await Promise.all([requirePermission("scan.perform"), req.json()]);
  const body = scanRequestSchema.parse(rawBody);

  // The rate limit and the pass lookup (action, event, holder) are independent reads: run them together.
  // The lookup has no side effects, so nothing is recorded before the limit check passes.
  const [allowed, cred] = await Promise.all([checkRateLimit("scan", staff.profileId, false), describeCredential(body.token)]);
  if (!allowed) return fail(429, "RATE_LIMITED", "Too many scan requests. Please slow down.");

  // Auto mode uses the action the pass was issued for.
  const action: "time_in" | "time_out" = body.action === "auto" ? (cred?.action ?? "time_in") : body.action;
  const result = await processScan(body.token, body.eventId, action, staff.profileId, body.idempotencyKey);

  // The event window is only needed to explain OUTSIDE_WINDOW.
  const ev = result.code === "OUTSIDE_WINDOW" ? await getEventById(body.eventId) : null;

  // Make rejections actionable for the person at the door.
  let msg = message(result.code);
  if (result.code === "WRONG_EVENT" && cred?.eventName) {
    msg = `This pass is for “${cred.eventName}”. Switch the event at the top of the scanner.`;
  } else if (result.code === "WRONG_ACTION" && cred) {
    msg = `This is a ${ACTION_LABEL[cred.action]} pass. Switch the scanner to ${ACTION_LABEL[cred.action]} or Auto.`;
  } else if (result.code === "OUTSIDE_WINDOW") {
    if (ev) {
      const w = action === "time_in" ? { opens: ev.time_in_opens_at, closes: ev.time_in_closes_at } : timeOutWindow(ev);
      const f = (iso: string) => formatInZone(iso, ev.timezone, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      msg = `${ACTION_LABEL[action]} scanning is open ${f(w.opens)} – ${f(w.closes)}. Edit the event to change this window.`;
    }
  }

  // Name + masked ID, only for a registration at the event being scanned (a pass from another event
  // reveals nothing about its holder). Staff are already authenticated.
  const holder = cred?.holder && result.registrationId === cred.registrationId ? cred.holder : null;
  const identity = holder && holder.event_id === body.eventId ? scannerIdentity(holder) : null;

  return ok({
    code: result.code,
    accepted: result.code === "ACCEPTED",
    action,
    message: msg,
    registrationId: result.registrationId,
    recordedAt: result.recordedAt,
    confirmationRef: result.confirmationRef,
    replayed: result.replayed,
    identity,
  });
});
