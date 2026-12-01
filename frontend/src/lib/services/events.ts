import "server-only";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import type { AttendanceRow, EventRow, PublicEvent, RegistrationRow } from "@/lib/types";
export type { PublicEvent };

type ParticipantAttendance = Pick<AttendanceRow, "time_in_at" | "time_out_at" | "status">;
// Only what the participants list shows (and decrypts); skips email, token hashes and lookup digests.
const PARTICIPANT_COLUMNS = "id, reference_code, section, registration_status, registered_at, participant_name_encrypted, student_id_encrypted";
type ParticipantListRow = Pick<RegistrationRow, "id" | "reference_code" | "section" | "registration_status" | "registered_at" | "participant_name_encrypted" | "student_id_encrypted">;
import type { EventParsed } from "@/lib/schemas";

/** Deduplicated per request (React cache): repeated calls in one render share one query. */
export const listPublishedEvents = cache(async (): Promise<EventRow[]> => {
  const db = createAdminClient();
  const { data } = await db
    .from("events")
    .select("*")
    .eq("status", "published")
    .order("starts_at", { ascending: true })
    .returns<EventRow[]>();
  return data ?? [];
});

export async function listAllEvents(page = 1, pageSize = 25): Promise<{ events: EventRow[]; total: number }> {
  const db = createAdminClient();
  const from = (page - 1) * pageSize;
  const { data, count } = await db
    .from("events")
    .select("*", { count: "exact" })
    .order("starts_at", { ascending: false })
    .range(from, from + pageSize - 1)
    .returns<EventRow[]>();
  return { events: data ?? [], total: count ?? 0 };
}

export const getEventById = cache(async (id: string): Promise<EventRow | null> => {
  const db = createAdminClient();
  const { data } = await db.from("events").select("*").eq("id", id).maybeSingle<EventRow>();
  return data;
});

export async function createEvent(parsed: EventParsed, profileId: string): Promise<EventRow> {
  const db = createAdminClient();
  const { data, error } = await db
    .from("events")
    .insert({
      name: parsed.name,
      description: parsed.description,
      venue: parsed.venue,
      organizer: parsed.organizer,
      timezone: parsed.timezone,
      starts_at: parsed.startsAt,
      ends_at: parsed.endsAt,
      registration_opens_at: parsed.registrationOpensAt,
      registration_closes_at: parsed.registrationClosesAt,
      time_in_opens_at: parsed.timeInOpensAt,
      time_in_closes_at: parsed.timeInClosesAt,
      time_out_opens_at: parsed.timeOutOpensAt,
      time_out_closes_at: parsed.timeOutClosesAt,
      time_in_qr_ttl_seconds: parsed.timeInQrTtlMinutes * 60,
      time_out_qr_ttl_seconds: parsed.timeOutQrTtlMinutes * 60,
      capacity: parsed.capacity,
      allow_time_in: parsed.allowTimeIn,
      allow_time_out: parsed.allowTimeOut,
      require_time_out: parsed.requireTimeOut,
      student_id_pattern: parsed.studentIdPattern,
      student_id_hint: parsed.studentIdHint,
      required_fields: parsed.requiredFields,
      status: parsed.status,
      created_by: profileId,
    })
    .select()
    .single<EventRow>();
  if (error) throw error;
  return data;
}

export async function updateEvent(id: string, parsed: EventParsed, actorId: string): Promise<EventRow> {
  const db = createAdminClient();
  const { data, error } = await db
    .from("events")
    .update({
      name: parsed.name,
      description: parsed.description,
      venue: parsed.venue,
      organizer: parsed.organizer,
      timezone: parsed.timezone,
      starts_at: parsed.startsAt,
      ends_at: parsed.endsAt,
      registration_opens_at: parsed.registrationOpensAt,
      registration_closes_at: parsed.registrationClosesAt,
      time_in_opens_at: parsed.timeInOpensAt,
      time_in_closes_at: parsed.timeInClosesAt,
      time_out_opens_at: parsed.timeOutOpensAt,
      time_out_closes_at: parsed.timeOutClosesAt,
      time_in_qr_ttl_seconds: parsed.timeInQrTtlMinutes * 60,
      time_out_qr_ttl_seconds: parsed.timeOutQrTtlMinutes * 60,
      capacity: parsed.capacity,
      allow_time_in: parsed.allowTimeIn,
      allow_time_out: parsed.allowTimeOut,
      require_time_out: parsed.requireTimeOut,
      student_id_pattern: parsed.studentIdPattern,
      student_id_hint: parsed.studentIdHint,
      required_fields: parsed.requiredFields,
      status: parsed.status,
    })
    .eq("id", id)
    .select()
    .single<EventRow>();
  if (error) throw error;
  // audit
  await db.from("attendance_audit_logs").insert({
    event_id: id,
    actor_user_id: actorId,
    action: "event.updated",
    metadata: { name: parsed.name, status: parsed.status },
  });
  return data;
}

export async function listParticipants(opts: {
  eventId: string;
  q?: string;
  section?: string;
  status?: string;
  page: number;
  pageSize: number;
  sort: string;
  dir: string;
}) {
  const db = createAdminClient();
  const from = (opts.page - 1) * opts.pageSize;
  // "cancelled" lives on the registration; the other statuses live on its attendance record.
  const byAttendance = !!opts.status && opts.status !== "cancelled";
  // Filtering on an embedded column only narrows the parent rows (and the count) with an inner join.
  const embed = byAttendance ? "attendance_records!inner" : "attendance_records";
  let q = db
    .from("registrations")
    .select(`${PARTICIPANT_COLUMNS}, ${embed}(time_in_at, time_out_at, status)`, { count: "exact" })
    .eq("event_id", opts.eventId);
  if (opts.section) q = q.ilike("section", `%${opts.section}%`);
  if (opts.status === "cancelled") q = q.eq("registration_status", "cancelled");
  else if (byAttendance) q = q.eq("attendance_records.status", opts.status!).neq("registration_status", "cancelled");
  q = q.order(opts.sort, { ascending: opts.dir === "asc" }).range(from, from + opts.pageSize - 1);
  const { data, count, error } = await q;
  if (error) throw error;
  // attendance_records.registration_id is unique, so PostgREST embeds it as a single object, not an array.
  const rows = ((data ?? []) as unknown as (ParticipantListRow & { attendance_records: ParticipantAttendance | ParticipantAttendance[] | null })[]).map(
    ({ attendance_records: att, ...reg }) => ({
      ...(reg as ParticipantListRow),
      attendance: (Array.isArray(att) ? att[0] : att) ?? null,
    }),
  );
  return { rows, total: count ?? 0 };
}

export function toPublicEvent(e: EventRow): PublicEvent {
  return {
    id: e.id,
    name: e.name,
    description: e.description,
    venue: e.venue,
    organizer: e.organizer,
    timezone: e.timezone,
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    registration_opens_at: e.registration_opens_at,
    registration_closes_at: e.registration_closes_at,
    time_in_opens_at: e.time_in_opens_at,
    time_in_closes_at: e.time_in_closes_at,
    time_out_opens_at: e.time_out_opens_at,
    time_out_closes_at: e.time_out_closes_at,
    capacity: e.capacity,
    allow_time_out: e.allow_time_out,
  };
}

/** A single published event for the public detail page; drafts and cancelled events stay hidden. */
export const getPublishedEvent = cache(async (id: string): Promise<EventRow | null> => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const db = createAdminClient();
  const { data } = await db.from("events").select("*").eq("id", id).eq("status", "published").maybeSingle<EventRow>();
  return data;
});

/** Active registration count per event (single batched query to avoid N parallel network requests). */
export async function countRegistrations(eventIds: string[]): Promise<Record<string, number>> {
  if (eventIds.length === 0) return {};
  const counts: Record<string, number> = {};
  for (const id of eventIds) counts[id] = 0;

  const db = createAdminClient();
  if (eventIds.length === 1) {
    const id = eventIds[0];
    const { count } = await db
      .from("registrations")
      .select("id", { count: "exact", head: true })
      .eq("event_id", id)
      .eq("registration_status", "registered");
    counts[id] = count ?? 0;
    return counts;
  }

  const { data, error } = await db
    .from("registrations")
    .select("event_id")
    .in("event_id", eventIds)
    .eq("registration_status", "registered");

  if (!error && data) {
    for (const r of data) {
      if (r.event_id) counts[r.event_id] = (counts[r.event_id] || 0) + 1;
    }
  }
  return counts;
}

/**
 * Active registration count per published event ending after `endsAfter`, filtered by the
 * event in the database (inner join), so it can run in parallel with listPublishedEvents().
 */
export async function countPublishedRegistrations(endsAfter: string): Promise<Record<string, number>> {
  const { data, error } = await createAdminClient()
    .from("registrations")
    .select("event_id, events!inner(status, ends_at)")
    .eq("registration_status", "registered")
    .eq("events.status", "published")
    .gte("events.ends_at", endsAfter)
    .returns<{ event_id: string }[]>();
  const counts: Record<string, number> = {};
  if (!error && data) for (const r of data) counts[r.event_id] = (counts[r.event_id] ?? 0) + 1;
  return counts;
}

export type DeleteEventResult =
  | { ok: true; registrations: number; attended: number }
  | { ok: false; code: "NOT_FOUND" | "REASON_REQUIRED" | "NOT_MIGRATED" | "ERROR" };

/** Permanently delete an event with its registrations and attendance (audited in the database). */
export async function deleteEvent(id: string, actorId: string, reason: string): Promise<DeleteEventResult> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, code: "NOT_FOUND" };
  const { data, error } = await createAdminClient().rpc("delete_event", { p_event_id: id, p_actor: actorId, p_reason: reason } as never);
  if (error) return { ok: false, code: /function .*delete_event|PGRST202/i.test(`${error.code} ${error.message}`) ? "NOT_MIGRATED" : "ERROR" };
  const r = data as { ok: boolean; code?: string; registrations?: number; attended?: number };
  if (!r.ok) return { ok: false, code: (r.code as "NOT_FOUND" | "REASON_REQUIRED") ?? "ERROR" };
  return { ok: true, registrations: r.registrations ?? 0, attended: r.attended ?? 0 };
}

export const PUBLIC_EVENTS_TAG = "public-events";

/**
 * Landing-page data (published events + registration counts) shared across requests for a short
 * window, so visitors don't wait on two database round-trips. Event edits purge it immediately
 * via PUBLIC_EVENTS_TAG; registration counts may lag by up to the revalidate window.
 */
export const getLandingEvents = unstable_cache(
  async (): Promise<{ events: EventRow[]; registered: Record<string, number> }> => {
    const cutoff = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const [events, registered] = await Promise.all([listPublishedEvents(), countPublishedRegistrations(cutoff)]);
    return { events, registered };
  },
  ["landing-events"],
  { revalidate: 30, tags: [PUBLIC_EVENTS_TAG] },
);
