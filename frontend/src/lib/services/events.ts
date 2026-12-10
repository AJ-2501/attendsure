import "server-only";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import { log } from "@/lib/logger";
import type { AttendanceRow, EventRow, PublicEvent, RegistrationRow } from "@/lib/types";
export type { PublicEvent };

// Only what the participants list shows (and decrypts); skips email, token hashes and lookup digests.
const PARTICIPANT_COLUMNS = "id, reference_code, section, registration_status, registered_at, participant_name_encrypted, student_id_encrypted";
type ParticipantListRow = Pick<RegistrationRow, "id" | "reference_code" | "section" | "registration_status" | "registered_at" | "participant_name_encrypted" | "student_id_encrypted">;
type ParticipantViewRow = ParticipantListRow & {
  time_in_at: AttendanceRow["time_in_at"] | null;
  time_out_at: AttendanceRow["time_out_at"] | null;
  attendance_status: AttendanceRow["status"] | null;
};
import type { EventParsed } from "@/lib/schemas";
import { normalizeParticipantFilters } from "@/lib/participant-filters";
import { applyParticipantFilters } from "@/lib/services/participant-query";
import { getSectionCatalog } from "@/lib/services/sections";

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

/** Insert a new event; returns only what the caller needs (no full-row read-back). */
export async function createEvent(parsed: EventParsed, profileId: string): Promise<Pick<EventRow, "id" | "status">> {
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
    .select("id, status")
    .single<Pick<EventRow, "id" | "status">>();
  if (error) throw error;
  // Creating an event is audited like editing and deleting one.
  const { error: auditError } = await db.from("attendance_audit_logs").insert({
    event_id: data.id,
    actor_user_id: profileId,
    action: "event.created",
    metadata: { name: parsed.name, status: parsed.status },
  });
  if (auditError) log.error("event_audit_failed", { action: "event.created", message: auditError.message });
  return data;
}

export async function updateEvent(id: string, parsed: EventParsed, actorId: string): Promise<EventRow> {
  const db = createAdminClient();
  // The pass settings before the edit decide whether issued passes need re-syncing below.
  const { data: before } = await db
    .from("events")
    .select("time_in_opens_at, time_in_qr_ttl_seconds, time_out_qr_ttl_seconds")
    .eq("id", id)
    .maybeSingle<Pick<EventRow, "time_in_opens_at" | "time_in_qr_ttl_seconds" | "time_out_qr_ttl_seconds">>();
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

  // Unused passes carry their expiry from when they were issued: re-derive it when the pass settings change,
  // or a pass issued under an older time-in opening / longer validity keeps a stale window (e.g. ~600 min left).
  // Only then: re-saving an unrelated field (a typo in the description) must not restart every pass's validity.
  // Same rule as register_participant / issue_credential: time-in is valid from max(now, opening) for its TTL.
  const now = Date.now();
  // Unknown previous settings (read failed): re-sync, as before this check existed.
  const timeInChanged =
    before?.time_in_opens_at == null ||
    before.time_in_qr_ttl_seconds == null ||
    Date.parse(before.time_in_opens_at) !== Date.parse(parsed.timeInOpensAt) ||
    before.time_in_qr_ttl_seconds !== parsed.timeInQrTtlMinutes * 60;
  const timeOutShortened = before?.time_out_qr_ttl_seconds == null || parsed.timeOutQrTtlMinutes * 60 < before.time_out_qr_ttl_seconds;
  const timeInExpiresAt = new Date(Math.max(now, Date.parse(parsed.timeInOpensAt)) + parsed.timeInQrTtlMinutes * 60_000).toISOString();
  // Time-out passes count from issue: only shorten ones that now outlive the new validity.
  const maxTimeOutExpiresAt = new Date(now + parsed.timeOutQrTtlMinutes * 60_000).toISOString();

  // Independent writes: run in parallel.
  const [timeIn, timeOut, audit] = await Promise.all([
    timeInChanged
      ? db
          .from("qr_credentials")
          .update({ expires_at: timeInExpiresAt })
          .eq("event_id", id)
          .eq("action", "time_in")
          .is("used_at", null)
          .is("revoked_at", null)
      : { error: null },
    timeOutShortened
      ? db
          .from("qr_credentials")
          .update({ expires_at: maxTimeOutExpiresAt })
          .eq("event_id", id)
          .eq("action", "time_out")
          .is("used_at", null)
          .is("revoked_at", null)
          .gt("expires_at", maxTimeOutExpiresAt)
      : { error: null },
    db.from("attendance_audit_logs").insert({
      event_id: id,
      actor_user_id: actorId,
      action: "event.updated",
      metadata: { name: parsed.name, status: parsed.status, passes_resynced: timeInChanged || timeOutShortened },
    }),
  ]);
  if (timeIn.error) throw timeIn.error;
  if (timeOut.error) throw timeOut.error;
  if (audit.error) log.error("event_audit_failed", { action: "event.updated", message: audit.error.message });
  return data;
}

export async function listParticipants(opts: {
  eventId: string;
  q?: string;
  department?: string;
  yearLevel?: string;
  section?: string;
  status?: string;
  page: number;
  pageSize: number;
}) {
  const db = createAdminClient();
  const from = (opts.page - 1) * opts.pageSize;
  // Same filter rules as the PDF export (participant-query.ts), so both always show the same rows.
  const filters = normalizeParticipantFilters(await getSectionCatalog(), opts);
  // participant_list_view flattens attendance onto each registration so the order holds across every page
  // (PostgREST can't order parents by an embedded column): Completed, Timed in, Not arrived, Cancelled;
  // within each, the most recent time-out / time-in / registration first.
  // A fresh builder per request: PostgREST builders are mutable, so one can't be reused for a second query.
  const base = () =>
    db
      .from("participant_list_view")
      .select(`${PARTICIPANT_COLUMNS}, time_in_at, time_out_at, attendance_status`, { count: "exact" })
      .eq("event_id", opts.eventId);
  const { data, count, error } = await applyParticipantFilters(base(), filters, "attendance_status")
    .order("status_rank", { ascending: true })
    .order("time_out_at", { ascending: false, nullsFirst: false })
    .order("time_in_at", { ascending: false, nullsFirst: false })
    .order("registered_at", { ascending: false })
    .range(from, from + opts.pageSize - 1)
    .returns<ParticipantViewRow[]>();
  // A page past the end (stale link, or fewer rows after a filter change) is "416 range not satisfiable":
  // show an empty page with the real total instead of crashing the whole page.
  if (error?.code === "PGRST103") {
    const { count: total } = await applyParticipantFilters(base(), filters, "attendance_status").range(0, 0).returns<ParticipantViewRow[]>();
    return { rows: [], total: total ?? 0 };
  }
  if (error) throw error;
  const rows = (data ?? []).map(({ time_in_at, time_out_at, attendance_status, ...reg }) => ({
    ...reg,
    // Left join: no attendance record yet means no status.
    attendance: attendance_status ? { time_in_at, time_out_at, status: attendance_status } : null,
  }));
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

  // One exact count per event (head requests return no rows), in parallel: never capped by PostgREST's max-rows.
  const results = await Promise.all(
    eventIds.map((id) =>
      db.from("registrations").select("id", { count: "exact", head: true }).eq("event_id", id).eq("registration_status", "registered"),
    ),
  );
  results.forEach(({ count }, i) => {
    counts[eventIds[i]] = count ?? 0;
  });
  return counts;
}

/**
 * Active registration count per published event ending after `endsAfter`, filtered by the
 * event in the database (inner join), so it can run in parallel with listPublishedEvents().
 */
export async function countPublishedRegistrations(endsAfter: string): Promise<Record<string, number>> {
  const db = createAdminClient();
  // Rows come back at most 1000 per request (PostgREST max-rows): page until a short page so counts never cap.
  const PAGE = 1000;
  const counts: Record<string, number> = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from("registrations")
      .select("id, event_id, events!inner(status, ends_at)")
      .eq("registration_status", "registered")
      .eq("events.status", "published")
      .gte("events.ends_at", endsAfter)
      .order("id")
      .range(from, from + PAGE - 1)
      .returns<{ event_id: string }[]>();
    if (error || !data) return counts;
    for (const r of data) counts[r.event_id] = (counts[r.event_id] ?? 0) + 1;
    if (data.length < PAGE) return counts;
  }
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
