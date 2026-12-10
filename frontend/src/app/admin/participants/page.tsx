import type { Metadata } from "next";
import { requirePagePermission } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { listAllEvents } from "@/lib/services/events";
import { listParticipants } from "@/lib/services/events";
import { envelopePreview } from "@/lib/redact";
import { formatInZone } from "@/lib/time";
import { clsx } from "clsx";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Lock } from "lucide-react";
import { hasActiveFilters, isStudentIdSearch, normalizeParticipantFilters, participantsQuery } from "@/lib/participant-filters";
import { openSearchTerm, sealSearchTerm } from "@/lib/crypto/tokens";
import { getSectionCatalog } from "@/lib/services/sections";
import ParticipantFilters from "./ParticipantFilters";
import ExportPdfButton from "../ExportPdfButton";

export const metadata: Metadata = { title: "Participants" };

const isUuid = (v: string | undefined): v is string => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Shortened 3DES envelope of the participant's name; never the plaintext. */
function EncryptedName({ preview }: { preview: string }) {
  return (
    <p className="flex items-center gap-1 text-xs text-[#4b6362] min-w-0" title="Name is encrypted (3DES). It is revealed only in the audited PDF export.">
      <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">Encrypted name:</span>
      <span className="font-mono truncate">{preview}</span>
    </p>
  );
}

export default async function ParticipantsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  // The section list is a shared cache: it loads alongside the search params, before the filters need it.
  const [sp, catalog] = await Promise.all([searchParams, getSectionCatalog()]);
  // Only a real event id reaches the database (anything else would be a Postgres error, not "no rows").
  const eventId = isUuid(sp.event) ? sp.event : "";
  const pageParam = Number.parseInt(sp.page ?? "1", 10);
  const page = Number.isFinite(pageParam) && pageParam > 0 ? Math.min(pageParam, 100_000) : 1;
  // A student-ID search travels only as a sealed token (?qs=); ?q= carries reference codes.
  // An old link with a plain student ID is swapped for a sealed one (replacing that history entry).
  const sealedQ = sp.qs ? openSearchTerm(sp.qs) : null;
  const sealedOk = sealedQ !== null && isStudentIdSearch(sealedQ);
  const searchExpired = Boolean(sp.qs) && !sealedOk;
  const rawQ = sealedOk ? sealedQ : sp.q && !isStudentIdSearch(sp.q) ? sp.q : "";
  // Unknown or mismatched college/section/status values from the URL are dropped here.
  const filters = normalizeParticipantFilters(catalog, { q: rawQ, department: sp.department ?? "", yearLevel: sp.yearLevel, section: sp.section, status: sp.status });
  if (sp.q && isStudentIdSearch(sp.q)) {
    redirect(`/admin/participants?${participantsQuery(eventId, { ...filters, q: sp.q }, page, sealSearchTerm(sp.q.trim()))}`);
  }
  const { q, department, yearLevel, section, status } = filters;
  const filtered = hasActiveFilters(filters);

  const loadRows = (id: string) =>
    listParticipants({
      eventId: id,
      q: q || undefined,
      department: department || undefined,
      yearLevel: yearLevel || undefined,
      section: section || undefined,
      status: status || undefined,
      page,
      pageSize: 25,
    });
  // Auth, the event list and (with ?event=) that event's rows all load in one parallel batch.
  const [staff, { events }, early] = await Promise.all([
    requirePagePermission("participants.view"),
    listAllEvents(1, 100),
    eventId ? loadRows(eventId) : null,
  ]);
  const activeEventId = eventId || events[0]?.id || "";
  const activeEvent = events.find((e) => e.id === activeEventId);
  // Pagination links reuse the sealed token this page was opened with.
  const pageLink = (n: number) => `?${participantsQuery(activeEventId, filters, n, sealedOk ? sp.qs : undefined)}`;

  let rows: Awaited<ReturnType<typeof loadRows>>["rows"] = [];
  let total = 0;
  const result = early ?? (activeEventId ? await loadRows(activeEventId) : null);
  if (result) {
    rows = result.rows;
    total = result.total;
  }

  const emptyText = filtered ? "No registrations match these filters. Try clearing some of them." : "No registrations found.";

  const STATUS_CLASS: Record<string, string> = {
    absent: "badge-gray",
    checked_in: "badge-blue",
    completed: "badge-green",
    cancelled: "badge-red",
  };

  return (
    <div className="space-y-6 animate-fade-up">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink">Participants</h1>
          <p className="text-slate-500 text-sm" aria-live="polite">
            {total.toLocaleString()} {total === 1 ? "registration" : "registrations"}
            {filtered ? " match these filters" : ""}
          </p>
        </div>
        {/* The export holds decrypted identities: only staff who may decrypt see it, and it asks who and why.
            It exports exactly the filtered rows on screen (all pages), or the whole event when unfiltered. */}
        {activeEventId && can(staff.role, "records.decrypt") && (
          <ExportPdfButton eventId={activeEventId} eventName={activeEvent?.name} filters={filters} matchCount={total} />
        )}
      </div>

      {/* Filters */}
      <ParticipantFilters
        sections={catalog}
        events={events}
        activeEventId={activeEventId}
        q={q}
        department={department}
        yearLevel={yearLevel}
        section={section}
        status={status}
        searchExpired={searchExpired}
      />

      {(() => {
        const tz = activeEvent?.timezone ?? "UTC";
        const items = rows.map((reg) => {
          // Names stay encrypted on this page; only the audited PDF export reveals them.
          const name = envelopePreview(reg.participant_name_encrypted);
          const att = reg.attendance;
          const attStatus = reg.registration_status === "cancelled" ? "cancelled" : (att?.status ?? "absent");
          const t = (iso?: string | null) => (iso ? formatInZone(iso, tz, { timeStyle: "short" }) : "—");
          return { reg, name, att, attStatus, timeIn: t(att?.time_in_at), timeOut: t(att?.time_out_at) };
        });
        const label = (s: string) => ({ absent: "Not arrived", checked_in: "Timed in", completed: "Completed", cancelled: "Cancelled" })[s] ?? s;
        return (
          <div className="card overflow-hidden">
            {/* Phone: card list */}
            <ul className="sm:hidden divide-y divide-[#eef4f3]">
              {items.length === 0 && <li className="py-10 text-center text-sm text-[#4b6362]">{emptyText}</li>}
              {items.map(({ reg, name, attStatus, timeIn, timeOut }) => (
                <li key={reg.id}>
                  <Link href={`/admin/participants/${reg.id}`} className="flex items-center gap-3 px-4 py-3 active:bg-[#f3f7f6]">
                    <div className="flex-1 min-w-0">
                      <p className="font-mono font-semibold text-ink truncate">{reg.reference_code}</p>
                      <EncryptedName preview={name} />
                      <p className="text-xs text-[#4b6362]">{reg.section}</p>
                      <p className="text-xs text-[#4b6362] mt-0.5">In {timeIn} · Out {timeOut}</p>
                    </div>
                    <span className={clsx("badge shrink-0", STATUS_CLASS[attStatus] ?? "badge-gray")}>{label(attStatus)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {/* Tablet & desktop: table */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="table-auto w-full">
                <thead>
                  <tr>
                    <th>Participant</th>
                    <th>Section</th>
                    <th>Time in</th>
                    <th>Time out</th>
                    <th>Status</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.length === 0 && (
                    <tr><td colSpan={6} className="py-10 text-center text-[#4b6362]">{emptyText}</td></tr>
                  )}
                  {items.map(({ reg, name, attStatus, timeIn, timeOut }) => (
                    <tr key={reg.id}>
                      <td>
                        <div className="font-mono font-semibold text-ink whitespace-nowrap">{reg.reference_code}</div>
                        <EncryptedName preview={name} />
                      </td>
                      <td className="text-[#4b6362]">{reg.section}</td>
                      <td className="text-xs text-[#4b6362] whitespace-nowrap">{timeIn}</td>
                      <td className="text-xs text-[#4b6362] whitespace-nowrap">{timeOut}</td>
                      <td><span className={clsx("badge whitespace-nowrap", STATUS_CLASS[attStatus] ?? "badge-gray")}>{label(attStatus)}</span></td>
                      <td>
                        <Link href={`/admin/participants/${reg.id}`} className="text-brand-600 text-sm font-semibold hover:underline">View</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
        {total > 0 && page > Math.ceil(total / 25) && (
          <div className="px-4 py-3 border-t border-[#eef4f3] text-sm text-[#4b6362]">
            This page is past the end of the list.{" "}
            <Link href={pageLink(Math.ceil(total / 25))} className="text-brand-600 font-semibold hover:underline">
              Go to the last page
            </Link>
          </div>
        )}
        {total > 25 && page <= Math.ceil(total / 25) && (
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-[#eef4f3] text-sm text-[#4b6362]">
            <span>Page {page} of {Math.ceil(total / 25)}</span>
            <div className="flex gap-2">
              {page > 1 && (
                <Link href={pageLink(page - 1)} prefetch={true} className="btn-secondary">← Prev</Link>
              )}
              {page < Math.ceil(total / 25) && (
                <Link href={pageLink(page + 1)} prefetch={true} className="btn-primary">Next →</Link>
              )}
            </div>
          </div>
        )}
          </div>
        );
      })()}
    </div>
  );
}
