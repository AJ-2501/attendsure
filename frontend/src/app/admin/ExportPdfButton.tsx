"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, BadgeCheck, CheckCircle2, Download, FileText, Filter, Loader2, Mail, RefreshCw, ShieldAlert, X } from "lucide-react";
import { describeFilters, exportPdfSchema, hasActiveFilters, type ParticipantFilterValues } from "@/lib/participant-filters";

type Field = "accessCode" | "reason";
type Errors = Partial<Record<Field | "form", string>>;
type Verification =
  | { status: "loading" }
  | { status: "none" }
  | { status: "verified"; verifiedEmail: string; verifiedName: string; expiresAt: string };

/** Why the Google step sent the admin back without a code (`?exportVerify=error&exportVerifyError=`). */
const VERIFY_ERRORS: Record<string, string> = {
  cancelled: "Google verification was cancelled. Verify again when you're ready.",
  domain: "Use your @ua.edu.ph Google account. Personal Google accounts can't verify exports.",
  student: "Student accounts can't verify exports. Use your staff or faculty @ua.edu.ph Google account.",
  not_allowed: "This Google account isn't allowed to export attendance. Use an account your administrator has approved.",
  unverified: "Google hasn't verified this email address. Use a verified @ua.edu.ph account.",
  state: "That verification expired or was started in another tab. Please verify again.",
  email: "The access code couldn't be emailed right now. Try again in a few minutes.",
  unavailable: "Export verification is unavailable right now. Try again in a few minutes.",
  oauth: "Couldn't verify with Google. Please try again.",
};

/** Server codes that end the verification: the dialog goes back to the Google step. */
const RESET_CODES = new Set(["VERIFICATION_REQUIRED", "ACCESS_CODE_USED", "ACCESS_CODE_EXPIRED", "ACCESS_CODE_LOCKED"]);
const OUTCOME_PARAMS = ["exportVerify", "exportVerifyError"];

/** File name from the server's Content-Disposition header (falls back to a dated default). */
function downloadName(res: Response) {
  const m = res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/);
  return m?.[1] ?? `attendance-${new Date().toISOString().slice(0, 10)}.pdf`;
}

/** Hand the PDF to the browser as a download without keeping it in memory any longer than needed. */
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** This page (path + filters), without a previous verification outcome: where Google sends the admin back. */
function currentReturnTo() {
  const url = new URL(window.location.href);
  OUTCOME_PARAMS.forEach((p) => url.searchParams.delete(p));
  return `${url.pathname}${url.search}`;
}

const verifyHref = () => `/api/auth/export-verify?returnTo=${encodeURIComponent(currentReturnTo())}`;

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/**
 * Audited attendance PDF export. The file contains decrypted names and student IDs, so the person at the
 * keyboard proves who they are with a @ua.edu.ph Google account (a separate OAuth flow: the admin stays
 * signed in), types the single-use access code emailed to that inbox, and gives a reason; the server logs
 * all of it before decrypting anything. With `filters` (the filters currently applied), only the matching
 * registrations are exported.
 */
export default function ExportPdfButton({
  eventId,
  eventName,
  className = "btn-secondary btn-sm gap-2",
  children,
  filters,
  matchCount,
}: {
  eventId: string;
  eventName?: string;
  className?: string;
  children?: React.ReactNode;
  /** Applied filters; omitted or empty exports the whole event. */
  filters?: ParticipantFilterValues;
  /** How many registrations match them (as listed on the page). */
  matchCount?: number;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [verification, setVerification] = useState<Verification>({ status: "loading" });
  const [accessCode, setAccessCode] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [done, setDone] = useState(false);
  const [exportedRows, setExportedRows] = useState<number | null>(null);
  const [justSent, setJustSent] = useState(false);
  const filtered = filters ? hasActiveFilters(filters) : false;
  const filterChips = filters ? describeFilters(filters) : [];
  const ids = { title: `${id}-title`, code: `${id}-code`, reason: `${id}-reason`, step: `${id}-step` };

  const loadStatus = useCallback(async () => {
    setVerification({ status: "loading" });
    try {
      const res = await fetch("/api/auth/export-verify/status", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      setVerification(res.ok && json?.data?.verified ? { status: "verified", ...json.data } : { status: "none" });
    } catch {
      setVerification({ status: "none" });
    }
  }, []);

  // Back from Google: open straight onto the code step (or the reason it failed), then tidy the URL so a
  // reload or a shared link doesn't reopen the dialog.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const outcome = sp.get("exportVerify");
    if (outcome !== "sent" && outcome !== "error") return;
    const url = new URL(window.location.href);
    OUTCOME_PARAMS.forEach((p) => url.searchParams.delete(p));
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    /* eslint-disable react-hooks/set-state-in-effect -- one-time sync from the URL Google redirected back to */
    setJustSent(outcome === "sent");
    setErrors(outcome === "error" ? { form: VERIFY_ERRORS[sp.get("exportVerifyError") ?? ""] ?? VERIFY_ERRORS.oauth } : {});
    /* eslint-enable react-hooks/set-state-in-effect */
    dialogRef.current?.showModal();
    void loadStatus();
  }, [loadStatus]);

  // The code step: put the cursor where the admin types next.
  useEffect(() => {
    if (verification.status === "verified" && dialogRef.current?.open) document.getElementById(ids.code)?.focus();
  }, [verification.status, ids.code]);

  function open() {
    // The reason and code are asked every time.
    setReason("");
    setAccessCode("");
    setErrors({});
    setDone(false);
    setJustSent(false);
    dialogRef.current?.showModal();
    void loadStatus();
  }

  function close() {
    if (!busy && !switching) dialogRef.current?.close();
  }

  async function switchAccount() {
    setSwitching(true);
    await fetch("/api/auth/export-verify/clear", { method: "POST", cache: "no-store" }).catch(() => undefined);
    window.location.assign(verifyHref());
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = exportPdfSchema.safeParse({ eventId, accessCode, reason, filters });
    if (!parsed.success) {
      const f = parsed.error.flatten().fieldErrors;
      const next: Errors = { accessCode: f.accessCode?.[0], reason: f.reason?.[0], form: f.eventId?.[0] };
      setErrors(next);
      document.getElementById(next.accessCode ? ids.code : ids.reason)?.focus();
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const res = await fetch("/api/reports/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
        cache: "no-store",
      });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        const code: string | undefined = json?.error?.code;
        const fields = (json?.error?.fields ?? {}) as Record<string, string[]>;
        if (code && RESET_CODES.has(code)) {
          setVerification({ status: "none" });
          setAccessCode("");
          setJustSent(false);
          setErrors({ form: json?.error?.message });
          return;
        }
        setErrors({
          accessCode: fields.accessCode?.[0],
          reason: fields.reason?.[0],
          form: fields.accessCode || fields.reason ? undefined : (json?.error?.message ?? "Export failed. Please try again."),
        });
        if (fields.accessCode) document.getElementById(ids.code)?.focus();
        return;
      }
      saveBlob(await res.blob(), downloadName(res));
      const rows = Number(res.headers.get("X-Row-Count"));
      setExportedRows(Number.isFinite(rows) ? rows : null);
      setDone(true);
      setReason("");
      setAccessCode("");
      setJustSent(false);
      // The code and verification were for this one export.
      setVerification({ status: "none" });
    } catch {
      setErrors({ form: "Can't reach the server. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  const fieldError = (field: Field, elId: string) =>
    errors[field] ? (
      <p id={`${elId}-err`} className="field-error flex items-center gap-1.5" role="alert">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {errors[field]}
      </p>
    ) : null;

  const verified = verification.status === "verified" ? verification : null;

  return (
    <>
      <button type="button" onClick={open} className={className}>
        {children ?? (
          <>
            {filtered ? <Filter className="w-4 h-4" aria-hidden="true" /> : <Download className="w-4 h-4" aria-hidden="true" />}
            {filtered ? "Export filtered PDF" : "Export PDF"}
          </>
        )}
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={ids.title}
        aria-describedby={ids.step}
        className="m-auto w-[calc(100%-2rem)] max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-[24px] p-0 bg-white text-ink shadow-2xl backdrop:bg-ink/60 backdrop:backdrop-blur-sm"
        onClick={(e) => e.target === dialogRef.current && close()}
        onCancel={(e) => (busy || switching) && e.preventDefault()}
      >
        <form onSubmit={submit} className="p-5 sm:p-6 flex flex-col gap-4" noValidate>
          <div className="flex items-start gap-3">
            <span className="w-11 h-11 rounded-full bg-warning-50 text-warning-600 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={ids.title} className="text-lg font-bold">Export attendance PDF</h2>
              {eventName && <p className="text-sm text-[#4b6362] break-words">{eventName}</p>}
            </div>
            <button type="button" onClick={close} disabled={busy || switching} className="btn-ghost w-11 h-11 p-0 -mr-2 -mt-2" aria-label="Close">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          <div className="rounded-2xl bg-warning-50 border border-warning-500/30 p-3.5 text-sm text-[#5c3a06]">
            This file contains <strong>decrypted names and student IDs</strong>. Your verified UA account, reason and the time are
            recorded in the audit log and printed on every page. Store the file securely and delete it when you no longer need it
            (Data Privacy Act of 2012).
          </div>

          {/* What will be in the file: the filtered rows on screen, or the whole event. */}
          <div className="rounded-2xl border border-[#dce7e5] bg-[#f3f7f6] p-3.5 text-sm text-[#23403f] flex flex-col gap-2">
            {filtered ? (
              <>
                <p>
                  Only the{" "}
                  <strong>
                    {matchCount !== undefined ? `${matchCount.toLocaleString()} ` : ""}registration{matchCount === 1 ? "" : "s"} matching your filters
                  </strong>{" "}
                  will be exported:
                </p>
                <ul className="flex flex-wrap gap-1.5" aria-label="Active filters">
                  {filterChips.map((c) => (
                    <li key={c} className="badge badge-blue max-w-full truncate">{c}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>
                <strong>All {matchCount !== undefined ? `${matchCount.toLocaleString()} ` : ""}registrations</strong> for this event will be exported.
              </p>
            )}
          </div>

          <p id={ids.step} className="text-xs font-semibold uppercase tracking-wide text-[#4b6362]" aria-live="polite">
            {verification.status === "loading"
              ? "Checking verification…"
              : verified
                ? "Step 2 of 2 · Enter your access code"
                : done
                  ? "Export complete"
                  : "Step 1 of 2 · Verify who is exporting"}
          </p>

          {verification.status === "loading" && (
            <div className="flex items-center gap-2 text-sm text-[#4b6362] min-h-11" role="status">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Checking your verification…
            </div>
          )}

          {verification.status === "none" && !done && (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-[#23403f]">
                Sign in with your <strong>@ua.edu.ph</strong> Google account to confirm who is exporting. We&apos;ll email a one-time
                access code to that inbox. You stay signed in to AttendSure.
              </p>
              {/* Full navigation (not a client-side Link): the route redirects to Google. The href is filled in on
                  click so it carries the filters applied right now. */}
              <a href="/api/auth/export-verify" onClick={(e) => (e.currentTarget.href = verifyHref())} className="btn-primary w-full">
                <BadgeCheck className="w-4 h-4" aria-hidden="true" /> Verify with @ua.edu.ph Google
              </a>
            </div>
          )}

          {verified && (
            <>
              <div className="rounded-2xl border border-success-500/30 bg-success-50 p-3.5 flex flex-col gap-2 min-w-0">
                <p className="flex items-start gap-2 text-sm text-success-700 min-w-0">
                  <BadgeCheck className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    Verified as <strong>{verified.verifiedName}</strong> ({verified.verifiedEmail})
                  </span>
                </p>
                <p className="flex items-start gap-2 text-xs text-[#23403f]">
                  <Mail className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    {justSent ? "We just emailed" : "We emailed"} an access code to this address. It works once and expires at{" "}
                    {timeOf(verified.expiresAt)}.
                  </span>
                </p>
                <button
                  type="button"
                  onClick={switchAccount}
                  disabled={busy || switching}
                  className="btn-ghost btn-sm self-start gap-1.5 -ml-2 text-brand-700"
                >
                  {switching ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
                  Use another Google account
                </button>
              </div>

              <div>
                <label htmlFor={ids.code} className="label">Access code *</label>
                <input
                  id={ids.code}
                  value={accessCode}
                  onChange={(e) => {
                    setAccessCode(e.target.value.toUpperCase());
                    if (errors.accessCode) setErrors((x) => ({ ...x, accessCode: undefined }));
                  }}
                  className="input font-mono tracking-[0.2em] uppercase"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="next"
                  maxLength={12}
                  placeholder="ABCD-EFGH"
                  aria-invalid={errors.accessCode ? true : undefined}
                  aria-describedby={errors.accessCode ? `${ids.code}-err` : `${ids.code}-hint`}
                />
                {fieldError("accessCode", ids.code) ?? (
                  <p id={`${ids.code}-hint`} className="mt-1 text-xs text-[#4b6362]">8 letters and numbers, from the email. Check spam if it isn&apos;t there.</p>
                )}
              </div>
              <div>
                <label htmlFor={ids.reason} className="label">Reason *</label>
                <textarea
                  id={ids.reason}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    if (errors.reason) setErrors((x) => ({ ...x, reason: undefined }));
                  }}
                  className="input min-h-24 py-2.5"
                  maxLength={500}
                  placeholder="e.g. Submitting attendance to the Dean's office"
                  aria-invalid={errors.reason ? true : undefined}
                  aria-describedby={errors.reason ? `${ids.reason}-err` : undefined}
                />
                {fieldError("reason", ids.reason)}
              </div>
            </>
          )}

          {errors.form && (
            <div role="alert" className="flex items-start gap-2 text-sm text-danger-600 bg-danger-50 border border-danger-500/20 rounded-xl px-3 py-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" /> <span>{errors.form}</span>
            </div>
          )}
          {done && !errors.form && (
            <p role="status" className="flex items-center gap-2 text-sm font-semibold text-success-700">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              {exportedRows !== null ? `Exported ${exportedRows.toLocaleString()} registration${exportedRows === 1 ? "" : "s"} and logged.` : "Export downloaded and logged."}
            </p>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
            <button type="button" onClick={close} disabled={busy || switching} className="btn-secondary">
              {done ? "Close" : "Cancel"}
            </button>
            {verified && (
              <button type="submit" disabled={busy} aria-busy={busy} className="btn-primary">
                {busy ? (
                  <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Preparing PDF…</>
                ) : (
                  <><FileText className="w-4 h-4" aria-hidden="true" /> Export &amp; download PDF</>
                )}
              </button>
            )}
          </div>
        </form>
      </dialog>
    </>
  );
}
