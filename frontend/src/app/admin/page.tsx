import type { Metadata } from "next";
import { requirePagePermission } from "@/lib/auth/session";
import { listAllEvents } from "@/lib/services/events";
import { getEventStats } from "@/lib/services/attendance";
import { effectiveStatus, STATUS_LABEL, formatInZone } from "@/lib/time";
import { ChevronRight, ScanLine, Plus, Users, Download } from "lucide-react";
import { clsx } from "clsx";
import Link from "next/link";
import DashboardRealtime from "./DashboardRealtime";
import DashboardEventSwitcher from "./DashboardEventSwitcher";
import ExportCsvButton from "./ExportCsvButton";
import { can } from "@/lib/auth/permissions";

export const metadata: Metadata = { title: "Dashboard" };

const QUICK_ACTION = "min-h-[4.5rem] rounded-2xl p-3 flex flex-col justify-between gap-2 font-semibold text-sm transition-colors";
const QUICK_PRIMARY = "bg-brand-600 text-white hover:bg-brand-700 shadow-[0_8px_20px_rgb(15_118_110/0.3)]";
const QUICK_SECONDARY = "card text-ink hover:border-brand-300";

const STATUS_CLASS: Record<string, string> = {
  ongoing: "badge-blue", open: "badge-green", upcoming: "badge-yellow",
  completed: "badge-gray", cancelled: "badge-red", draft: "badge-gray",
};

function ProgressRing({ pct }: { pct: number }) {
  const r = 40, c = 2 * Math.PI * r;
  return (
    <svg role="img" aria-label={`${pct} percent timed in`} viewBox="0 0 96 96" className="w-24 h-24 shrink-0">
      <defs>
        <linearGradient id="seal-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--color-seal-green)" />
          <stop offset="55%" stopColor="var(--color-seal-slate)" />
          <stop offset="100%" stopColor="var(--color-seal-purple)" />
        </linearGradient>
      </defs>
      <circle cx="48" cy="48" r={r} fill="none" stroke="#e1ecea" strokeWidth="10" />
      <circle
        cx="48" cy="48" r={r} fill="none" stroke="url(#seal-ring)" strokeWidth="10" strokeLinecap="round"
        strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 48 48)"
      />
      <text x="48" y="54" textAnchor="middle" fontSize="20" fontWeight="800" fill="var(--color-ink)">{pct}%</text>
    </svg>
  );
}

export default async function AdminDashboard({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const now = new Date();
  // With ?event=, that event's stats load alongside the event list.
  const requestedStatsP = searchParams.then(({ event }) => (event && /^[0-9a-f-]{36}$/i.test(event) ? getEventStats(event) : undefined));
  // Event list → primary event → its stats runs as one chain alongside auth, so the dashboard costs
  // max(auth, events + stats) instead of auth/events first and stats after. Nothing renders unless auth passes.
  const dataP = Promise.all([searchParams, listAllEvents(1, 100)]).then(async ([{ event: requestedId }, { events: allEvents }]) => {
    // The chosen event (?event=), else the most relevant one (ongoing > open > newest).
    const primary = allEvents.find((e) => e.id === requestedId)
      ?? allEvents.find((e) => effectiveStatus(e, now) === "ongoing")
      ?? allEvents.find((e) => effectiveStatus(e, now) === "open")
      ?? allEvents[0];
    const requestedStats = primary?.id === requestedId ? await requestedStatsP : undefined;
    const stats = !primary ? null : requestedStats !== undefined ? requestedStats : await getEventStats(primary.id);
    return { allEvents, primary, stats };
  });
  // Unused when the chain doesn't need it; keep a rejection from going unhandled.
  requestedStatsP.catch(() => undefined);
  const [staff, { allEvents, primary, stats }] = await Promise.all([requirePagePermission("dashboard.view"), dataP]);
  const events = allEvents.slice(0, 10);
  const pct = stats && stats.registered > 0 ? Math.round((stats.timed_in / stats.registered) * 100) : 0;

  return (
    <div className="space-y-6 animate-fade-up">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-ink">Dashboard</h1>
      </div>

      {/* Quick actions: the most frequent jobs, one tap away */}
      <nav aria-label="Quick actions" className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {[
          { href: "/admin/scanner", icon: ScanLine, label: "Scan QR", primary: true },
          { href: primary ? `/admin/participants?event=${primary.id}` : "/admin/participants", icon: Users, label: "Attendance" },
          { href: "/admin/events/new", icon: Plus, label: "New event" },
        ].map(({ href, icon: Icon, label, primary: isPrimary }) => (
          <Link key={label} href={href} prefetch={true} className={clsx(QUICK_ACTION, isPrimary ? QUICK_PRIMARY : QUICK_SECONDARY)}>
            <Icon className="w-5 h-5" aria-hidden="true" />
            {label}
          </Link>
        ))}
        {/* Decrypting export: asks who and why, and is audited (staff with records.decrypt only). */}
        {primary && can(staff.role, "records.decrypt") && (
          <ExportCsvButton eventId={primary.id} eventName={primary.name} className={clsx(QUICK_ACTION, QUICK_SECONDARY, "text-left")}>
            <Download className="w-5 h-5" aria-hidden="true" />
            Export CSV
          </ExportCsvButton>
        )}
      </nav>

      {primary && (
        <section className="space-y-3" aria-label="Event statistics">
          <DashboardEventSwitcher
            selectedId={primary.id}
            events={allEvents.map((e) => ({
              id: e.id,
              name: e.name,
              status: effectiveStatus(e, now),
              date: formatInZone(e.starts_at, e.timezone, { dateStyle: "medium" }),
            }))}
          >
            {stats ? (
              <div className="flex items-center gap-5">
                <ProgressRing pct={pct} />
                <div className="min-w-0 flex flex-col gap-1">
                  <span className="text-xs font-bold tracking-wide uppercase text-[#4b6362]">Timed in</span>
                  <span className="text-[28px] font-extrabold leading-none text-ink">
                    {stats.timed_in.toLocaleString()} <span className="text-base font-semibold text-[#4b6362]">/ {stats.registered.toLocaleString()}</span>
                  </span>
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-ink truncate">{primary.name}</span>
                    <span className={clsx("badge shrink-0", STATUS_CLASS[effectiveStatus(primary, now)] ?? "badge-gray")}>{STATUS_LABEL[effectiveStatus(primary, now)]}</span>
                  </span>
                  <Link href={`/admin/reports?event=${primary.id}`} prefetch={true} className="text-sm font-semibold text-brand-600 inline-flex items-center gap-0.5 min-h-8">
                    Full report <ChevronRight className="w-4 h-4" />
                  </Link>
                </div>
              </div>
            ) : (
              <p className="py-6 text-center text-sm text-[#4b6362]">Statistics for this event aren&apos;t available right now. Try again in a moment.</p>
            )}
          </DashboardEventSwitcher>
          {stats && (
            <div className="grid grid-cols-3 lg:grid-cols-6 gap-2.5">
              <Stat label="Timed out" value={stats.timed_out} />
              <Stat label="Not arrived" value={stats.not_arrived} />
              <Stat label="Rejected" value={stats.rejected_scans} tone="danger" />
              <Stat label="Still inside" value={stats.checked_in} className="hidden lg:flex" />
              <Stat label="Accepted scans" value={stats.accepted_scans} className="hidden lg:flex" />
              <Stat label="Cancelled" value={stats.cancelled} className="hidden lg:flex" />
            </div>
          )}
        </section>
      )}

      {primary && <DashboardRealtime key={primary.id} eventId={primary.id} />}

      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-ink">All events</h2>
          <Link href="/admin/events/new" prefetch={true} className="btn-secondary btn-sm"><Plus className="w-4 h-4" /> New event</Link>
        </div>

        {/* Phone: tappable list */}
        <ul className="sm:hidden card divide-y divide-[#eef4f3] overflow-hidden">
          {events.map((e) => {
            const status = effectiveStatus(e, now);
            return (
              <li key={e.id}>
                <Link href={`/admin/events/${e.id}`} className="flex items-center gap-3 px-4 py-3 min-h-16 active:bg-[#f3f7f6]">
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-ink truncate">{e.name}</p>
                    <p className="text-xs text-[#4b6362]">{formatInZone(e.starts_at, e.timezone, { dateStyle: "medium" })} · {e.venue}</p>
                  </div>
                  <span className={clsx("badge shrink-0", STATUS_CLASS[status] ?? "badge-gray")}>{STATUS_LABEL[status]}</span>
                  <ChevronRight className="w-4 h-4 text-[#4b6362] shrink-0" />
                </Link>
              </li>
            );
          })}
          {events.length === 0 && <li className="p-8 text-center text-sm text-[#4b6362]">No events yet.</li>}
        </ul>

        {/* Tablet & desktop: table */}
        <div className="hidden sm:block card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-auto w-full">
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Date</th>
                  <th>Status</th>
                  <th>Capacity</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => {
                  const status = effectiveStatus(e, now);
                  return (
                    <tr key={e.id}>
                      <td>
                        <div className="font-semibold text-ink">{e.name}</div>
                        <div className="text-xs text-[#4b6362]">{e.venue}</div>
                      </td>
                      <td className="text-[#4b6362]">{formatInZone(e.starts_at, e.timezone, { dateStyle: "medium" })}</td>
                      <td>
                        <span className={clsx("badge", STATUS_CLASS[status] ?? "badge-gray")}>{STATUS_LABEL[status]}</span>
                      </td>
                      <td className="text-[#4b6362]">{e.capacity.toLocaleString()}</td>
                      <td>
                        <Link href={`/admin/events/${e.id}`} className="text-brand-600 text-sm font-semibold hover:underline">Manage</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, tone, className }: { label: string; value: number; tone?: "danger"; className?: string }) {
  return (
    <div className={clsx("card p-3 flex flex-col gap-0.5", className)}>
      <span className={clsx("text-[22px] font-extrabold leading-tight", tone === "danger" && value > 0 ? "text-danger-600" : "text-ink")}>
        {value.toLocaleString()}
      </span>
      <span className="text-xs text-[#4b6362]">{label}</span>
    </div>
  );
}
