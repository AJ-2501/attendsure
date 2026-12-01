"use client";
import { useActionState, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { AlertTriangle, ChevronDown, Clock, Loader2, LogOut, Plus, QrCode, RefreshCw, Save, Sun } from "lucide-react";
import { STUDENT_ID_EXAMPLE, YEAR_LEVELS } from "@/lib/schemas";
import { createClient } from "@/lib/supabase/client";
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
      onClick={async () => {
        setBusy(true);
        try {
          await createClient().auth.signOut();
        } finally {
          // Hard navigation so no signed-in router cache survives into the next session.
          window.location.replace("/student/login");
        }
      }}
      className="w-11 h-11 rounded-xl flex items-center justify-center text-white hover:bg-white/10"
      aria-label="Sign out"
    >
      {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <LogOut className="w-5 h-5" />}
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
}: {
  registrationId: string;
  action: "time_in" | "time_out";
  initial: { token: string; expiresAt: string } | null;
  eventName?: string;
  attendeeName?: string;
  maskedStudentId?: string;
  section?: string;
  referenceCode?: string;
}) {
  const router = useRouter();
  const [pass, setPass] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const left = useCountdown(pass?.expiresAt ?? null);
  const expired = pass !== null && left !== null && left <= 0;
  const label = action === "time_in" ? "Time in" : "Time out";
  const noun = action === "time_in" ? "time-in" : "time-out";

  function generate() {
    setError(null);
    start(async () => {
      const r = await requestAttendancePass(registrationId, action);
      if (r.ok) {
        setPass({ token: r.token, expiresAt: r.expiresAt });
        // Background refresh without delaying pass display
        setTimeout(() => router.refresh(), 50);
      } else setError(r.error);
    });
  }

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
        <p className="text-sm font-semibold text-ink flex items-center gap-1.5" aria-live="polite">
          <Clock className="w-4 h-4 text-brand-600" aria-hidden="true" /> {left === null ? "Valid for a few minutes" : `Valid for ${m}:${String(s).padStart(2, "0")}`}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <button type="button" onClick={generate} disabled={pending} className="btn-primary btn-lg w-full">
        {pending ? <><Loader2 className="w-4 h-4 animate-spin" /> Generating…</> : <><QrCode className="w-5 h-5" aria-hidden="true" /> {expired ? `Generate a new ${noun} QR` : `Get my ${noun} QR`}</>}
      </button>
      {expired && <p className="text-xs text-center text-[#4b6362]">Your previous {noun} QR expired.</p>}
      {error && <p role="alert" className="text-sm font-semibold text-danger-600 text-center">{error}</p>}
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

/** Saved student details used for one-tap registration. */
export function ProfileForm({ initial, open }: { initial: ProfileValues | null; open: boolean }) {
  const [state, action] = useActionState<ProfileState, FormData>(saveProfileAction, null);
  const f = state?.fields ?? {};
  const err = (k: keyof ProfileValues) =>
    f[k]?.[0] ? (
      <p id={`p-${k}-msg`} className="field-error flex items-center gap-1.5" role="alert">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {f[k][0]}
      </p>
    ) : null;
  const aria = (k: keyof ProfileValues, hasHint = false) => ({
    "aria-invalid": f[k] ? true : undefined,
    "aria-describedby": f[k] || hasHint ? `p-${k}-msg` : undefined,
  });
  const v = initial ?? { fullName: "", studentId: "", section: "", yearLevel: "", department: "College of Nursing and Pharmacy" };
  return (
    <details id="my-details" className="card overflow-hidden group scroll-mt-4" open={open}>
      <summary className="cursor-pointer min-h-14 px-4 font-semibold text-ink flex items-center gap-2 list-none">
        <span className="flex-1">{initial ? "My details" : "Add your student details"}</span>
        {!initial && <span className="badge badge-yellow">Required</span>}
        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <form action={action} className="px-4 pb-4 flex flex-col gap-3" noValidate>
        <p className="text-sm text-[#4b6362]">Used when you get a QR pass for an event. Your name and student ID are stored encrypted.</p>
        <div>
          <label htmlFor="p-fullName" className="label">Full name</label>
          <input id="p-fullName" name="fullName" defaultValue={v.fullName} maxLength={120} className="input" autoComplete="name" placeholder="e.g. Juan Dela Cruz" {...aria("fullName")} />
          {err("fullName")}
        </div>
        <div>
          <label htmlFor="p-studentId" className="label">Student ID</label>
          <input id="p-studentId" name="studentId" defaultValue={v.studentId} className="input font-mono" inputMode="numeric" maxLength={12} placeholder={`e.g. ${STUDENT_ID_EXAMPLE}`} {...aria("studentId", true)} />
          {err("studentId") ?? <p id="p-studentId-msg" className="mt-1 text-xs text-[#4b6362]">10 digits, no dash — e.g. {STUDENT_ID_EXAMPLE}</p>}
        </div>
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 gap-3">
          <div className="min-w-0">
            <label htmlFor="p-section" className="label">Section</label>
            <input id="p-section" name="section" defaultValue={v.section} maxLength={40} className="input" autoCapitalize="characters" placeholder="e.g. BSN-1A" {...aria("section")} />
            {err("section")}
          </div>
          <div className="min-w-0">
            <label htmlFor="p-yearLevel" className="label">Year level</label>
            <select id="p-yearLevel" name="yearLevel" defaultValue={v.yearLevel} className="input" {...aria("yearLevel")}>
              <option value="" disabled>Select…</option>
              {YEAR_LEVELS.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            {err("yearLevel")}
          </div>
        </div>
        <div>
          <label htmlFor="p-department" className="label">College / department</label>
          <input id="p-department" name="department" defaultValue={v.department} maxLength={120} className="input" {...aria("department")} />
          {err("department")}
        </div>
        {state?.message && <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm font-semibold text-success-700" : "text-sm font-semibold text-danger-600"}>{state.message}</p>}
        <SaveButton />
      </form>
    </details>
  );
}
