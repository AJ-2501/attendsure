import type { Metadata } from "next";
import Link from "next/link";
import { clsx } from "clsx";
import { CalendarDays, CheckCircle2, Circle, Clock, MapPin, ShieldCheck, AlertTriangle, XCircle, LogIn, LogOut, PartyPopper, CalendarClock } from "lucide-react";
import { requireStudentPage } from "@/lib/auth/session";
import { getOwnStudentProfile, getStudentDashboard, listOpenEventsForStudent, type StudentEventRecord } from "@/lib/services/students";
import { getSectionCatalog } from "@/lib/services/sections";
import { activeSections } from "@/lib/schemas";
import { formatInZone, formatTimeRange } from "@/lib/time";
import { Logo } from "@/components/Brand";
import SiteFooter from "@/components/SiteFooter";
import { AttendancePass, AutoRefresh, ClaimForm, GetQrButton, OpenPassButton, ProfileForm, RefreshButton, SignOutButton } from "./StudentControls";
import { openPass, quickRegisterAction } from "./actions";

export const metadata: Metadata = { title: "My attendance", robots: { index: false } };
export const dynamic = "force-dynamic";

type VerdictKey = "complete" | "active" | "incomplete" | "absent" | "pending" | "cancelled";
type Verdict = { key: VerdictKey; label: string; tone: string; icon: typeof CheckCircle2 };

function verdict(r: StudentEventRecord, now: number): Verdict {
  const a = r.attendance;
  const ended = now >= Date.parse(r.event.ends_at);
  const needsOut = r.event.allow_time_out && r.event.require_time_out;
  if (r.registrationStatus === "cancelled") return { key: "cancelled", label: "Registration cancelled", tone: "badge-gray", icon: XCircle };
  if (a?.time_in_at && (a.time_out_at || !needsOut)) return { key: "complete", label: "Attendance complete", tone: "badge-green", icon: ShieldCheck };
  if (a?.time_in_at && !ended) return { key: "active", label: "Timed in · time out pending", tone: "badge-blue", icon: Clock };
  if (a?.time_in_at) return { key: "incomplete", label: "No time-out recorded", tone: "badge-yellow", icon: AlertTriangle };
  if (ended) return { key: "absent", label: "No time-in recorded", tone: "badge-red", icon: XCircle };
  return { key: "pending", label: "Not timed in yet", tone: "badge-gray", icon: Circle };
}

function Step({ icon: Icon, label, at, refCode, tz, enabled }: { icon: typeof LogIn; label: string; at: string | null | undefined; refCode: string | null | undefined; tz: string; enabled: boolean }) {
  const done = Boolean(at);
  return (
    <div className={clsx("rounded-2xl border p-3 flex flex-col gap-1 min-w-0", done ? "bg-success-50 border-success-500/30" : "bg-white border-[#dce7e5]")}>
      <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#4b6362]">
        <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
      </span>
      {!enabled ? (
        <span className="text-sm font-semibold text-[#4b6362]">Not required</span>
      ) : done ? (
        <>
          <span className="flex items-center gap-1.5 text-base font-bold text-success-700">
            <CheckCircle2 className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
            {formatInZone(at, tz, { timeStyle: "short" })}
          </span>
          <span className="text-xs text-[#4b6362]">{formatInZone(at, tz, { dateStyle: "medium" })}</span>
          {refCode && <span className="font-mono text-[11px] text-[#23403f] truncate" title="Confirmation reference">Ref {refCode}</span>}
        </>
      ) : (
        <span className="text-base font-bold text-ink">Not yet</span>
      )}
    </div>
  );
}

/** What the student should do right now for this event, with the right QR. */
function PassPanel({
  r,
  now,
  attendeeName,
  maskedStudentId,
}: {
  r: StudentEventRecord;
  now: number;
  attendeeName?: string;
  maskedStudentId?: string;
}) {
  const tz = r.event.timezone;
  const a = r.attendance;
  const fmt = (iso: string) => formatInZone(iso, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  if (r.registrationStatus !== "registered") return null;

  if (!a?.time_in_at && r.event.allow_time_in) {
    const closes = Date.parse(r.event.time_in_closes_at);
    if (now >= closes) return null;
    const ttlMinutes = Math.round(r.event.time_in_qr_ttl_seconds / 60);
    // Shown as soon as the student is registered: the pass is issued then, and only becomes scannable
    // (and starts its countdown) when time-in opens.
    return (
      <div className="rounded-2xl bg-[#f3f7f6] p-4 flex flex-col items-center gap-3 text-center">
        <p className="font-bold text-ink flex items-center gap-2"><LogIn className="w-4 h-4 text-brand-600" aria-hidden="true" /> Time-in pass</p>
        <div className="w-full">
          <AttendancePass
            registrationId={r.registrationId}
            action="time_in"
            initial={r.timeIn}
            eventName={r.event.name}
            attendeeName={attendeeName}
            maskedStudentId={maskedStudentId}
            section={r.section}
            referenceCode={r.referenceCode}
            opensAt={r.event.time_in_opens_at}
            opensLabel={fmt(r.event.time_in_opens_at)}
            ttlMinutes={ttlMinutes}
            serverNow={now}
            timezone={r.event.timezone}
          />
        </div>
        <p className="text-xs text-[#4b6362]">
          Show it at the door. Each QR is valid for {ttlMinutes} {ttlMinutes === 1 ? "minute" : "minutes"} and renews automatically · time-in closes {fmt(r.event.time_in_closes_at)}.
        </p>
      </div>
    );
  }

  if (a?.time_in_at && !a.time_out_at && r.event.allow_time_out) {
    const opens = Date.parse(r.timeOutWindow.opens);
    const closes = Date.parse(r.timeOutWindow.closes);
    if (now >= closes) return null;
    return (
      <div className="rounded-2xl bg-[#f3f7f6] p-4 flex flex-col items-center gap-3 text-center">
        <p className="font-bold text-ink flex items-center gap-2"><LogOut className="w-4 h-4 text-brand-600" aria-hidden="true" /> Time-out pass</p>
        {now < opens ? (
          <p className="text-sm font-semibold text-[#8a4b06]">Time-out opens {fmt(r.timeOutWindow.opens)}. Come back then to get your QR.</p>
        ) : (
          <>
            <div className="w-full">
              <AttendancePass
                registrationId={r.registrationId}
                action="time_out"
                initial={r.timeOut}
                eventName={r.event.name}
                attendeeName={attendeeName}
                maskedStudentId={maskedStudentId}
                section={r.section}
                referenceCode={r.referenceCode}
                serverNow={now}
                timezone={r.event.timezone}
              />
            </div>
            <p className="text-xs text-[#4b6362]">
              Show it when you&apos;re leaving. Each QR is valid for {Math.round(r.event.time_out_qr_ttl_seconds / 60)} {Math.round(r.event.time_out_qr_ttl_seconds / 60) === 1 ? "minute" : "minutes"} and renews automatically · time-out closes {fmt(r.timeOutWindow.closes)}.
            </p>
          </>
        )}
      </div>
    );
  }
  return null;
}

function RecordCard({
  r,
  now,
  highlight,
  attendeeName,
  maskedStudentId,
}: {
  r: StudentEventRecord;
  now: number;
  highlight?: boolean;
  attendeeName?: string;
  maskedStudentId?: string;
}) {
  const v = verdict(r, now);
  const tz = r.event.timezone;
  const ended = now >= Date.parse(r.event.ends_at);
  const VIcon = v.icon;
  return (
    <article className={clsx("card p-4 flex flex-col gap-3", highlight && "ring-2 ring-brand-400")}>
      <div className="min-w-0">
        <h3 className="font-bold text-ink leading-snug">
          <Link href={`/events/${r.event.id}`} prefetch={true} className="hover:text-brand-700">{r.event.name}</Link>
        </h3>
        <p className="mt-0.5 text-[13px] text-[#4b6362] flex items-center gap-1.5">
          <CalendarDays className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {formatInZone(r.event.starts_at, tz, { dateStyle: "medium" })} · {formatTimeRange(r.event.starts_at, r.event.ends_at, tz)}
        </p>
        <p className="text-[13px] text-[#4b6362] flex items-center gap-1.5 min-w-0">
          <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">{r.event.venue}</span>
        </p>
      </div>
      <span className={clsx("badge self-start", v.tone)}>
        <VIcon className="w-3.5 h-3.5" aria-hidden="true" /> {v.label}
      </span>

      <PassPanel r={r} now={now} attendeeName={attendeeName} maskedStudentId={maskedStudentId} />

      <div className="grid grid-cols-2 gap-2.5">
        <Step icon={LogIn} label="Time in" at={r.attendance?.time_in_at} refCode={r.attendance?.time_in_ref} tz={tz} enabled={r.event.allow_time_in} />
        <Step icon={LogOut} label="Time out" at={r.attendance?.time_out_at} refCode={r.attendance?.time_out_ref} tz={tz} enabled={r.event.allow_time_out} />
      </div>
      <div className="flex items-center justify-between gap-3 text-xs text-[#4b6362]">
        <span>Registration <span className="font-mono text-[#23403f]">{r.referenceCode}</span></span>
        <span>{r.section}</span>
      </div>
      {!ended && r.registrationStatus === "registered" && v.key !== "complete" && (
        <form action={openPass}>
          <input type="hidden" name="registrationId" value={r.registrationId} />
          <OpenPassButton />
        </form>
      )}
    </article>
  );
}

export default async function StudentDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; registered?: string; regError?: string; register?: string; welcome?: string }>;
}) {
  const { error, registered, regError, register, welcome } = await searchParams;
  // Unfinished registration goes to onboarding first, keeping the event to register for.
  const student = await requireStudentPage(register);
  // Independent reads in one parallel batch (indexed: registrations_linked_profile_idx, events_status_starts_idx, qr_registration_idx).
  const [data, profile, openEvents, catalog] = await Promise.all([
    getStudentDashboard(student.profileId),
    getOwnStudentProfile(student),
    listOpenEventsForStudent(student.profileId),
    getSectionCatalog(),
  ]);
  const target = register ? openEvents.find((e) => e.id === register) : undefined;
  const now = new Date().getTime();
  const verdicts = data.records.map((r) => verdict(r, now).key);
  const count = (k: VerdictKey) => verdicts.filter((v) => v === k).length;
  const firstName = (profile?.fullName ?? data.fullName ?? "").split(" ")[0];

  const current = data.records
    .filter((r) => now < Date.parse(r.event.ends_at) + 2 * 3600_000 && r.registrationStatus === "registered")
    .sort((a, b) => a.event.starts_at.localeCompare(b.event.starts_at));
  const past = data.records.filter((r) => !current.includes(r));
  // Refresh fast only while a pass can actually be scanned (an early time-in pass waits for time-in to open).
  const showingQr = current.some(
    (r) => (r.timeIn && now >= Date.parse(r.event.time_in_opens_at)) || r.timeOut || (r.attendance?.time_in_at && !r.attendance.time_out_at),
  );

  return (
    <div className="min-h-dvh flex flex-col">
      <AutoRefresh fast={showingQr} registrationIds={current.map((r) => r.registrationId)} />
      <header className="bg-ink text-white pt-[env(safe-area-inset-top)]">
        <div className="max-w-3xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <Logo size="sm" tone="dark" />
          <div className="flex items-center gap-1.5 shrink-0">
            <RefreshButton />
            <SignOutButton />
          </div>
        </div>
        <div className="max-w-3xl mx-auto px-4 pt-2 pb-12">
          <p className="text-sm text-[#a7c9c6]">My attendance</p>
          <h1 className="text-[26px] font-extrabold leading-tight">{firstName ? `Hi, ${firstName}` : "Welcome"}</h1>
          {(profile || data.maskedStudentId) && (
            <p className="font-mono text-sm text-[#a7c9c6] mt-0.5">
              ID {profile ? profile.studentId.slice(0, 4) + "••••" + profile.studentId.slice(-2) : data.maskedStudentId}
              {profile?.section ? ` · ${profile.section}` : ""}
            </p>
          )}
        </div>
      </header>

      {/* flex-1 fills short pages so the footer sits at the bottom of the screen, not mid-page. */}
      <main className="flex-1 w-full max-w-3xl mx-auto px-4 -mt-8 mb-12 flex flex-col gap-5">
        {registered && (
          <div role="status" className="card p-4 flex items-start gap-3 border-success-500/30 bg-success-50">
            <PartyPopper className="w-5 h-5 text-success-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-sm text-[#0e4d33]">
              <p className="font-bold">You&apos;re registered!</p>
              <p>Your QR pass is below. Reference code <span className="font-mono font-semibold">{registered}</span>.</p>
            </div>
          </div>
        )}
        {welcome && (
          <div role="status" className="card p-4 flex items-start gap-3 border-success-500/30 bg-success-50">
            <PartyPopper className="w-5 h-5 text-success-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-sm text-[#0e4d33]">
              <p className="font-bold">Your account is ready.</p>
              <p>When an event opens, tap <strong>Get QR pass</strong> below and show it at the door.</p>
            </div>
          </div>
        )}
        {regError && <div role="alert" className="scan-rejected text-sm font-semibold">{regError}</div>}
        {target && (
          <section aria-labelledby="confirm-title" className="card p-4 ring-2 ring-brand-300 flex flex-col gap-3">
            <div>
              <p className="text-xs font-bold tracking-[0.08em] uppercase text-brand-700">Register for this event?</p>
              <h2 id="confirm-title" className="font-bold text-ink text-lg leading-snug">{target.name}</h2>
              <p className="text-[13px] text-[#4b6362]">
                {formatInZone(target.starts_at, target.timezone, { dateStyle: "medium" })} · {formatTimeRange(target.starts_at, target.ends_at, target.timezone)} · {target.venue}
              </p>
            </div>
            {profile ? (
              <form action={quickRegisterAction}>
                <input type="hidden" name="eventId" value={target.id} />
                <GetQrButton label="Register & get QR pass" />
              </form>
            ) : (
              <Link href="#my-details" className="btn-secondary">Add your details first</Link>
            )}
          </section>
        )}
        {error && (
          <div role="alert" className="scan-rejected text-sm font-semibold">
            {error === "rate" ? "Too many requests. Please wait a few minutes." : "Couldn't open that pass. Refresh and try again."}
          </div>
        )}

        <section aria-label="Summary" className="card p-4 grid grid-cols-3 divide-x divide-[#eef4f3] text-center shadow-[0_8px_24px_rgb(11_46_47/0.08)]">
          <div className="px-1">
            <p className="text-2xl font-extrabold text-success-700">{count("complete")}</p>
            <p className="text-xs text-[#4b6362]">Complete</p>
          </div>
          <div className="px-1">
            <p className="text-2xl font-extrabold text-brand-700">{count("active") + count("pending")}</p>
            <p className="text-xs text-[#4b6362]">In progress</p>
          </div>
          <div className="px-1">
            <p className={clsx("text-2xl font-extrabold", count("incomplete") + count("absent") > 0 ? "text-danger-600" : "text-ink")}>{count("incomplete") + count("absent")}</p>
            <p className="text-xs text-[#4b6362]">Needs attention</p>
          </div>
        </section>

        {current.length > 0 && (
          <section aria-labelledby="current" className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <h2 id="current" className="text-xs font-bold tracking-[0.08em] uppercase text-[#4b6362]">Your passes</h2>
              {openEvents.length > 0 && <Link href="#open-events" className="text-sm font-semibold text-brand-600 min-h-11 inline-flex items-center">+ Get another pass</Link>}
            </div>
            {current.map((r) => (
              <RecordCard
                key={r.registrationId}
                r={r}
                now={now}
                highlight={r.referenceCode === registered}
                attendeeName={profile?.fullName ?? data.fullName ?? undefined}
                maskedStudentId={profile ? profile.studentId.slice(0, 4) + "••••" + profile.studentId.slice(-2) : data.maskedStudentId ?? undefined}
              />
            ))}
          </section>
        )}

        <section id="open-events" aria-labelledby="open-title" className="flex flex-col gap-3 scroll-mt-4">
          <h2 id="open-title" className="text-xs font-bold tracking-[0.08em] uppercase text-[#4b6362]">Open events</h2>
          {openEvents.length === 0 ? (
            <div className="card p-6 text-center flex flex-col items-center gap-2">
              <CalendarClock className="w-10 h-10 text-brand-300" aria-hidden="true" />
              <p className="font-bold text-ink">No events are open right now</p>
              <p className="text-sm text-[#4b6362]">
                You can sign in anytime. When an event opens for registration it appears here, and you can get your QR pass with one tap.
              </p>
            </div>
          ) : (
            openEvents.map((e) => (
              <article key={e.id} className="card p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1 min-w-0">
                  <h3 className="font-bold text-ink leading-snug">
                    <Link href={`/events/${e.id}`} prefetch={true} className="hover:text-brand-700">{e.name}</Link>
                  </h3>
                  <p className="mt-0.5 text-[13px] text-[#4b6362] flex items-center gap-1.5">
                    <CalendarDays className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {formatInZone(e.starts_at, e.timezone, { dateStyle: "medium" })} · {formatTimeRange(e.starts_at, e.ends_at, e.timezone)}
                  </p>
                  <p className="text-[13px] text-[#4b6362] flex items-center gap-1.5 min-w-0">
                    <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">{e.venue}</span>
                  </p>
                </div>
                {profile ? (
                  <form action={quickRegisterAction}>
                    <input type="hidden" name="eventId" value={e.id} />
                    <GetQrButton />
                  </form>
                ) : (
                  <Link href="#my-details" className="btn-secondary">Add details first</Link>
                )}
              </article>
            ))
          )}
        </section>

        {past.length > 0 && (
          <section aria-labelledby="history" className="flex flex-col gap-3">
            <h2 id="history" className="text-xs font-bold tracking-[0.08em] uppercase text-[#4b6362]">Attendance history</h2>
            {past.map((r) => (
              <RecordCard
                key={r.registrationId}
                r={r}
                now={now}
                attendeeName={profile?.fullName ?? data.fullName ?? undefined}
                maskedStudentId={profile ? profile.studentId.slice(0, 4) + "••••" + profile.studentId.slice(-2) : data.maskedStudentId ?? undefined}
              />
            ))}
          </section>
        )}

        {profile && <ProfileForm initial={profile} open={Boolean(regError)} sections={activeSections(catalog)} />}
        <ClaimForm />

        <p className="text-center text-xs text-[#4b6362]">
          Times are recorded by the scanner and can&apos;t be edited by you. Keep your reference codes as proof of attendance.
        </p>
      </main>
      <SiteFooter />
    </div>
  );
}
