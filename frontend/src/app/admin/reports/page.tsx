import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/lib/auth/session";
import { listAllEvents } from "@/lib/services/events";
import { getFilteredEventReport } from "@/lib/services/attendance";
import { ArrowRight, BarChart2 } from "lucide-react";
import { can } from "@/lib/auth/permissions";
import { describeFilters, hasActiveFilters, normalizeParticipantFilters, participantsQuery } from "@/lib/participant-filters";
import ExportPdfButton from "../ExportPdfButton";
import { getSectionCatalog } from "@/lib/services/sections";
import ReportFilters from "./ReportFilters";
import ReportsCharts from "./ReportsCharts";

export const metadata: Metadata = { title: "Reports" };

const isUuid = (v: string | undefined): v is string => !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  // The section list is a shared cache: it loads alongside the search params, before the filters need it.
  const [sp, catalog] = await Promise.all([searchParams, getSectionCatalog()]);
  // Unknown or mismatched college / year level / section values from the URL are dropped (same rules as Participants).
  // Reports have no search or status filter: they show every attendance state.
  const filters = normalizeParticipantFilters(catalog, { department: sp.department, yearLevel: sp.yearLevel, section: sp.section });
  const { department, yearLevel, section } = filters;
  const filtered = hasActiveFilters(filters);

  const loadReport = (id: string) => getFilteredEventReport(id, { department, yearLevel, section });
  // Auth, the event list and (with a valid ?event=) that event's report all load in one parallel batch.
  const [staff, { events }, early] = await Promise.all([
    requirePagePermission("reports.view"),
    listAllEvents(1, 50),
    isUuid(sp.event) ? loadReport(sp.event) : null,
  ]);
  const eventId = (isUuid(sp.event) ? sp.event : undefined) ?? events[0]?.id ?? "";
  const activeEvent = events.find((e) => e.id === eventId);
  const report = early ?? (eventId ? await loadReport(eventId) : null);
  const stats = report?.stats;
  const chips = describeFilters(filters);

  return (
    <div className="space-y-5 sm:space-y-8 animate-fade-up">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-ink">Attendance Reports</h1>
          {activeEvent && (
            <p className="text-slate-500 text-sm break-words">
              {activeEvent.name}
              {filtered && <span className="text-[#4b6362]"> · {chips.join(" · ")}</span>}
            </p>
          )}
        </div>
        {/* Exports exactly this slice (all attendance states, including cancelled registrations). */}
        {eventId && report && can(staff.role, "records.decrypt") && (
          <ExportPdfButton eventId={eventId} eventName={activeEvent?.name} filters={filters} matchCount={report.matching} />
        )}
      </div>

      <ReportFilters sections={catalog} events={events} activeEventId={eventId} department={department} yearLevel={yearLevel} section={section} />

      {stats && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4" aria-live="polite">
            {[
              { label: "Registered", value: stats.registered },
              { label: "Timed In", value: stats.timed_in },
              { label: "Timed Out", value: stats.timed_out },
              { label: "Attendance Rate", value: `${stats.registered > 0 ? Math.round((stats.timed_in / stats.registered) * 100) : 0}%` },
            ].map((s) => (
              <div key={s.label} className="stat-card">
                <span className="stat-value text-slate-900">{s.value.toLocaleString()}</span>
                <span className="stat-label">{s.label}</span>
              </div>
            ))}
          </div>

          {can(staff.role, "participants.view") && (
            <Link
              href={`/admin/participants?${participantsQuery(eventId, filters)}`}
              prefetch={true}
              className="inline-flex items-center gap-1.5 min-h-11 text-sm font-semibold text-brand-700 hover:underline underline-offset-4"
            >
              View matching participants <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </Link>
          )}

          {stats.registered > 0 ? (
            <ReportsCharts departmentData={report.departmentData} sectionData={report.sectionData} yearData={report.yearData} />
          ) : (
            <div className="card p-10 text-center text-slate-500">
              <p>{filtered ? "No registrations match these filters. Try clearing some of them." : "No registrations for this event yet."}</p>
            </div>
          )}
        </>
      )}

      {!stats && <div className="card p-12 text-center text-slate-400"><BarChart2 className="w-10 h-10 mx-auto mb-3 opacity-30" /><p>Select an event to view reports.</p></div>}
    </div>
  );
}
