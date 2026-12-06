"use client";
import { useActionState, useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { AlertTriangle, ChevronDown, Clock, Loader2, Lock, LogOut, Plus, QrCode, RefreshCw, Save, Sun } from "lucide-react";
import { currentDepartmentAndSection } from "@/lib/schemas";
import DepartmentSectionFields, { sectionFitsDepartment } from "@/components/DepartmentSectionFields";
import { signOutEverywhere } from "@/lib/auth/sign-out";
import { claimAction, requestAttendancePass, saveProfileAction, type ClaimState, type ProfileState } from "./actions";

/**
 * Re-fetch attendance while the tab is visible so a scan shows up without reloading.
 * Faster while a QR is on screen (the student is likely standing at the scanner).
 */
export function AutoRefresh({ fast }: { fast: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, fast ? 6_000 : 30_000);
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [router, fast]);
  return null;
}

export function RefreshButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button type="button" onClick={() => start(() => router.refresh())} className="w-11 h-11 rounded-xl flex items-center justify-center text-white hover:bg-white/10" aria-label="Refresh attendance">
      <RefreshCw className={pending ? "w-5 h-5 animate-spin" : "w-5 h-5"} />
    </button>
  );
}

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={() => {
        setBusy(true);
        void signOutEverywhere("/?signedOut=1");
      }}
      className="h-11 min-w-11 px-3 rounded-xl inline-flex items-center justify-center gap-2 text-sm font-semibold text-white whitespace-nowrap hover:bg-white/10 disabled:cursor-wait disabled:opacity-80"
    >
      {busy ? (
        <>
          <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" /> <span className="max-[359px]:sr-only">Signing out…</span>
        </>
      ) : (
        <>
          <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" /> <span className="max-[359px]:sr-only">Sign out</span>
        </>
      )}
    </button>
  );
}

import SaveQrButton from "@/components/SaveQrButton";
import { getQrDataUrl } from "@/lib/qr-cache";

export function OpenPassButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="btn-secondary w-full">
      {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" aria-hidden="true" />}
      Open full-screen pass
    </button>
  );
}

/** Renders a QR token large and high-contrast for the scanner, with option to save as PNG to photos. */
export function QrImage({
  token,
  label,
  eventName,
  attendeeName,
  maskedStudentId,
  section,
  referenceCode,
  expiresAt,
}: {
  token: string;
  label: string;
  eventName?: string;
  attendeeName?: string;
  maskedStudentId?: string;
  section?: string;
  referenceCode?: string;
  expiresAt?: string | null;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getQrDataUrl(token, { width: 560 }).then((url) => {
      if (alive) setSrc(url);
    });
    return () => {
      alive = false;
    };
  }, [token]);
  return (
    <div className="flex flex-col items-center gap-2.5 w-full">
      <div className="rounded-2xl border-2 border-brand-600 p-3 bg-white shadow-sm">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element -- generated data URL
          <img src={src} alt={`${label} QR code`} width={240} height={240} className="w-[min(240px,62vw)] h-auto select-none [image-rendering:pixelated]" />
        ) : (
          <div className="w-[min(240px,62vw)] aspect-square flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-brand-300" aria-hidden="true" />
          </div>
        )}
      </div>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-[#23403f]">
        <Sun className="w-3.5 h-3.5" aria-hidden="true" /> Turn up your screen brightness
      </p>
      {src && (
        <SaveQrButton
          token={token}
          label={label}
          eventName={eventName}
          attendeeName={attendeeName}
          maskedStudentId={maskedStudentId}
          section={section}
          referenceCode={referenceCode}
          expiresAt={expiresAt}
          className="w-full sm:w-auto mt-1"
        />
      )}
    </div>
  );
}

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** Whether this tab is in front. The server renders "visible"; React keeps it while hydrating (no mismatch). */
function useTabVisible() {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === "visible", () => true);
}

/** Milliseconds until `until`; null until mounted so server and client render the same HTML. */
function useCountdown(until: string | null) {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!until) return;
    const tick = () => setLeft(Date.parse(until) - Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [until]);
  return left;
}

/** Time-in / time-out pass: generated on demand (short-lived), shown with a live countdown and save-to-photos. */
export function AttendancePass({
  registrationId,
  action,
  initial,
  eventName,
  attendeeName,
  maskedStudentId,
  section,
  referenceCode,
  opensAt,
  opensLabel,
  ttlMinutes,
}: {
  registrationId: string;
  action: "time_in" | "time_out";
  initial: { token: string; expiresAt: string } | null;
  eventName?: string;
  attendeeName?: string;
  maskedStudentId?: string;
  section?: string;
  referenceCode?: string;
  /** When the window opens. A pass issued earlier (at registration) only starts its countdown then. */
  opensAt?: string;
  /** `opensAt` formatted in the event's time zone (server-side, so it's the same for everyone). */
  opensLabel?: string;
  ttlMinutes?: number;
}) {
  const [pass, setPass] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const visible = useTabVisible();
  const left = useCountdown(pass?.expiresAt ?? null);
  const untilOpen = useCountdown(opensAt ?? null);
  // null until mounted (server and client agree); then true while the window hasn't opened yet.
  const beforeOpen = untilOpen !== null && untilOpen > 0;
  const expired = pass !== null && left !== null && left <= 0;
  const needsPass = pass === null || expired;
  const label = action === "time_in" ? "Time in" : "Time out";
  const noun = action === "time_in" ? "time-in" : "time-out";

  // Adopt a pass the server already has (issued at registration, or on another device) — only when its token
  // actually changes, so the dashboard's background refreshes never reset the QR on screen.
  const [syncedToken, setSyncedToken] = useState(initial?.token ?? null);
  if ((initial?.token ?? null) !== syncedToken) {
    setSyncedToken(initial?.token ?? null);
    if (initial) setPass(initial);
  }

  function generate() {
    start(async () => {
      setError(null);
      const r = await requestAttendancePass(registrationId, action);
      // The returned token renders straight away; no page refresh needed.
      if (r.ok) setPass({ token: r.token, expiresAt: r.expiresAt });
      else setError(r.error);
    });
  }

  // Get the pass without a click: when there is none yet (e.g. registered before passes were issued at
  // registration), or when it expired once the window is open. One automatic try per missing/expired pass,
  // and only while the tab is visible, so a background tab doesn't keep re-issuing (each new pass replaces
  // the previous one). After a failure the button below retries.
  const autoTriedFor = useRef<string | null>(null);
  const passKey = pass?.token ?? "none";
  useEffect(() => {
    if (!needsPass || !visible || autoTriedFor.current === passKey) return;
    autoTriedFor.current = passKey;
    generate();
    // generate is stable in behaviour (reads only props); re-running on its identity would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsPass, visible, passKey]);

  if (pass && !expired) {
    const ms = left ?? 0;
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return (
      <div className="flex flex-col items-center gap-2 w-full">
        <QrImage
          token={pass.token}
          label={label}
          eventName={eventName}
          attendeeName={attendeeName}
          maskedStudentId={maskedStudentId}
          section={section}
          referenceCode={referenceCode}
          expiresAt={pass.expiresAt}
        />
        {beforeOpen ? (
          // Issued early: nothing is ticking yet, and scanning only works once the window opens.
          <p className="text-sm font-semibold text-[#8a4b06] flex items-center gap-1.5 text-balance" aria-live="polite">
            <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
            {noun === "time-in" ? "Time-in" : "Time-out"} opens {opensLabel}
            {ttlMinutes ? ` · Valid for ${ttlMinutes} min once ${noun} starts` : ""}
          </p>
        ) : (
          <p className="text-sm font-semibold text-ink flex items-center gap-1.5" aria-live="polite">
            <Clock className="w-4 h-4 text-brand-600" aria-hidden="true" />
            {left === null || (opensAt && untilOpen === null) ? "Valid for a few minutes" : `Valid for ${m}:${String(s).padStart(2, "0")}`}
          </p>
        )}
      </div>
    );
  }

  // Generating (or about to, automatically): hold the QR's exact footprint so nothing jumps when it appears.
  if (pending || (visible && !error)) {
    return (
      <div className="flex flex-col items-center gap-2.5 w-full" role="status" aria-live="polite">
        <div className="rounded-2xl border-2 border-dashed border-brand-200 p-3 bg-white">
          <div className="w-[min(240px,62vw)] aspect-square flex flex-col items-center justify-center gap-3 text-brand-700">
            <Loader2 className="w-8 h-8 animate-spin" aria-hidden="true" />
            <span className="text-sm font-semibold">Generating your QR pass…</span>
          </div>
        </div>
        {expired && <p className="text-xs text-[#4b6362]">Your previous {noun} QR expired — making a new one.</p>}
      </div>
    );
  }

  // Fallback: automatic generation failed (or the tab is hidden): let the student retry by hand.
  return (
    <div className="flex flex-col gap-2">
      <button type="button" onClick={generate} disabled={pending} className="btn-primary btn-lg w-full">
        <QrCode className="w-5 h-5" aria-hidden="true" /> {error ? "Try again" : expired ? `Generate a new ${noun} QR` : `Get my ${noun} QR`}
      </button>
      {error &&
        (beforeOpen ? (
          <p role="status" className="text-sm font-semibold text-[#8a4b06] text-center">
            Your QR isn&apos;t ready yet. {noun === "time-in" ? "Time-in" : "Time-out"} opens {opensLabel}.
          </p>
        ) : (
          <p role="alert" className="text-sm font-semibold text-danger-600 text-center">{error}</p>
        ))}
    </div>
  );
}

function ClaimSubmit() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="btn-primary w-full">
      {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" aria-hidden="true" />} Add registration
    </button>
  );
}

/** Add an older registration (made before the account existed) with its reference code. */
export function ClaimForm({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const [state, action] = useActionState<ClaimState, FormData>(claimAction, null);
  const f = state?.fields ?? {};
  return (
    <details className="card overflow-hidden group" open={defaultOpen}>
      <summary className="cursor-pointer min-h-14 px-4 font-semibold text-ink flex items-center gap-2 list-none">
        <Plus className="w-4 h-4 text-brand-600" aria-hidden="true" /> Add a registration with a reference code
      </summary>
      <form action={action} className="px-4 pb-4 flex flex-col gap-3" noValidate>
        <p className="text-sm text-[#4b6362]">Registered before you had an account? Enter your student ID and the reference code from that registration.</p>
        <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-3">
          <div className="min-w-0">
            <label htmlFor="claim-id" className="label">Student ID</label>
            <input
              id="claim-id"
              name="studentId"
              className="input font-mono"
              inputMode="numeric"
              placeholder="2020001234"
              autoComplete="off"
              maxLength={32}
              aria-invalid={f.studentId ? true : undefined}
              aria-describedby={f.studentId ? "claim-id-msg" : undefined}
            />
            {f.studentId?.[0] && (
              <p id="claim-id-msg" className="field-error flex items-center gap-1.5" role="alert">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {f.studentId[0]}
              </p>
            )}
          </div>
          <div className="min-w-0">
            <label htmlFor="claim-ref" className="label">Reference code</label>
            <input
              id="claim-ref"
              name="referenceCode"
              className="input font-mono uppercase"
              placeholder="SA-XXXX-XXXX"
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="done"
              maxLength={12}
              aria-invalid={f.referenceCode ? true : undefined}
              aria-describedby={f.referenceCode ? "claim-ref-msg" : undefined}
            />
            {f.referenceCode?.[0] && (
              <p id="claim-ref-msg" className="field-error flex items-center gap-1.5" role="alert">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {f.referenceCode[0]}
              </p>
            )}
          </div>
        </div>
        {state?.message && !state.fields && (
          <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm font-semibold text-success-700" : "text-sm font-semibold text-danger-600"}>
            {state.message}
          </p>
        )}
        <ClaimSubmit />
      </form>
    </details>
  );
}

export function GetQrButton({ label = "Get QR pass" }: { label?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="btn-primary w-full sm:w-auto sm:min-w-40">
      {pending ? <><Loader2 className="w-4 h-4 animate-spin" /> Generating…</> : <><QrCode className="w-4 h-4" aria-hidden="true" /> {label}</>}
    </button>
  );
}

function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className="btn-primary w-full">
      {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" aria-hidden="true" />} Save details
    </button>
  );
}

type ProfileValues = { fullName: string; studentId: string; section: string; yearLevel: string; department: string };

/** A saved value the student can see but not change (bound at registration). */
function LockedField({ id, label, value, hint, mono }: { id: string; label: string; value: string; hint: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="label inline-flex items-center gap-1.5">
        {label} <Lock className="w-3.5 h-3.5 text-[#4b6362]" aria-hidden="true" />
      </label>
      {/* No name attribute: locked values are never submitted. */}
      <input id={id} value={value} readOnly aria-readonly="true" aria-describedby={`${id}-msg`} className={`input bg-[#eef4f3] text-[#23403f] cursor-default${mono ? " font-mono" : ""}`} />
      <p id={`${id}-msg`} className="mt-1 text-xs text-[#4b6362]">{hint}</p>
    </div>
  );
}

/** Saved student details used for one-tap registration. Name and student ID are locked; college and section stay editable. */
export function ProfileForm({ initial, open }: { initial: ProfileValues; open: boolean }) {
  const [state, action] = useActionState<ProfileState, FormData>(saveProfileAction, null);
  // Legacy values (e.g. "College of Nursing and Pharmacy", a typed-in section) start empty so the student picks from the new lists.
  const saved = currentDepartmentAndSection(initial.department, initial.section);
  const needsUpdate = !saved.department || !saved.section;
  const [department, setDepartment] = useState<string>(saved.department);
  const [section, setSection] = useState<string>(saved.section);
  const f = state?.fields ?? {};
  const v = initial;
  return (
    <details id="my-details" className="card overflow-hidden group scroll-mt-4" open={open || needsUpdate}>
      <summary className="cursor-pointer min-h-14 px-4 font-semibold text-ink flex items-center gap-2 list-none">
        <span className="flex-1">My details</span>
        {needsUpdate && <span className="badge badge-yellow">Update needed</span>}
        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <form action={action} className="px-4 pb-4 flex flex-col gap-3" noValidate>
        <p className="text-sm text-[#4b6362]">Used when you get a QR pass for an event. Your name and student ID are stored encrypted.</p>
        {needsUpdate && (
          <p role="note" className="flex items-start gap-2 rounded-xl border border-warning-500/40 bg-warning-50 px-3 py-2.5 text-sm text-[#5c3a06]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-warning-600" aria-hidden="true" />
            <span>Colleges and sections are now picked from a list. Choose yours below and save before registering for an event.</span>
          </p>
        )}
        <LockedField id="p-fullName" label="Full name" value={v.fullName} hint="From your Google account." />
        <LockedField id="p-studentId" label="Student ID" value={v.studentId} mono hint="Permanently linked to your account. Contact the event organizer if it's wrong." />
        <DepartmentSectionFields
          idPrefix="p-"
          department={department}
          section={section}
          departmentProps={{
            name: "department",
            value: department,
            onChange: (e) => {
              setDepartment(e.target.value);
              // A section from the other college no longer fits: clear it so the student picks again.
              if (!sectionFitsDepartment(section, e.target.value)) setSection("");
            },
          }}
          sectionProps={{ name: "section", value: section, onChange: (e) => setSection(e.target.value) }}
          departmentError={f.department?.[0]}
          sectionError={f.section?.[0] ?? f.yearLevel?.[0]}
          yearLevelName="yearLevel"
        />
        {state?.message && <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm font-semibold text-success-700" : "text-sm font-semibold text-danger-600"}>{state.message}</p>}
        <SaveButton />
      </form>
    </details>
  );
}
