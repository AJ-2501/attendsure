"use client";
import { useId, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Filter, Loader2, ShieldAlert, X } from "lucide-react";
import { describeFilters, exportCsvSchema, hasActiveFilters, type ParticipantFilterValues } from "@/lib/participant-filters";

type Field = "decryptedBy" | "reason";
type Errors = Partial<Record<Field | "form", string>>;

/** File name from the server's Content-Disposition header (falls back to a dated default). */
function downloadName(res: Response) {
  const m = res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/);
  return m?.[1] ?? `attendance-${new Date().toISOString().slice(0, 10)}.csv`;
}

/** Hand the CSV to the browser as a download without keeping it in memory any longer than needed. */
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

/**
 * Audited attendance export. The CSV contains decrypted names and student IDs, so the person at the
 * keyboard and a reason are required; the server logs both before decrypting anything. With `filters`
 * (the Participants filters currently applied), only the matching registrations are exported.
 */
export default function ExportCsvButton({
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
  const [decryptedBy, setDecryptedBy] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [exportedRows, setExportedRows] = useState<number | null>(null);
  const filtered = filters ? hasActiveFilters(filters) : false;
  const filterChips = filters ? describeFilters(filters) : [];
  const ids = { title: `${id}-title`, by: `${id}-by`, reason: `${id}-reason` };

  function open() {
    // The name is kept for the next export in this tab; the reason is asked every time.
    setReason("");
    setErrors({});
    setDone(false);
    dialogRef.current?.showModal();
  }

  function close() {
    if (!busy) dialogRef.current?.close();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = exportCsvSchema.safeParse({ eventId, decryptedBy, reason, filters });
    if (!parsed.success) {
      const f = parsed.error.flatten().fieldErrors;
      const next: Errors = { decryptedBy: f.decryptedBy?.[0], reason: f.reason?.[0], form: f.eventId?.[0] };
      setErrors(next);
      document.getElementById(next.decryptedBy ? ids.by : ids.reason)?.focus();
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
        const fields = (json?.error?.fields ?? {}) as Record<string, string[]>;
        setErrors({
          decryptedBy: fields.decryptedBy?.[0],
          reason: fields.reason?.[0],
          form: json?.error?.message ?? "Export failed. Please try again.",
        });
        return;
      }
      saveBlob(await res.blob(), downloadName(res));
      const rows = Number(res.headers.get("X-Row-Count"));
      setExportedRows(Number.isFinite(rows) ? rows : null);
      setDone(true);
      setReason("");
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

  return (
    <>
      <button type="button" onClick={open} className={className}>
        {children ?? (
          <>
            {filtered ? <Filter className="w-4 h-4" aria-hidden="true" /> : <Download className="w-4 h-4" aria-hidden="true" />}
            {filtered ? "Export filtered CSV" : "Export CSV"}
          </>
        )}
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={ids.title}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-[24px] p-0 bg-white text-ink shadow-2xl backdrop:bg-ink/60 backdrop:backdrop-blur-sm"
        onClick={(e) => e.target === dialogRef.current && close()}
        onCancel={(e) => busy && e.preventDefault()}
      >
        <form onSubmit={submit} className="p-5 sm:p-6 flex flex-col gap-4" noValidate>
          <div className="flex items-start gap-3">
            <span className="w-11 h-11 rounded-full bg-warning-50 text-warning-600 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={ids.title} className="text-lg font-bold">Export attendance CSV</h2>
              {eventName && <p className="text-sm text-[#4b6362] break-words">{eventName}</p>}
            </div>
            <button type="button" onClick={close} disabled={busy} className="btn-ghost w-11 h-11 p-0 -mr-2 -mt-2" aria-label="Close">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          <div className="rounded-2xl bg-warning-50 border border-warning-500/30 p-3.5 text-sm text-[#5c3a06]">
            This file contains <strong>decrypted names and student IDs</strong>. Your name, reason and the time are recorded in the
            audit log. Store the file securely and delete it when you no longer need it (Data Privacy Act of 2012).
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

          <div>
            <label htmlFor={ids.by} className="label">Your full name *</label>
            <input
              id={ids.by}
              value={decryptedBy}
              onChange={(e) => {
                setDecryptedBy(e.target.value);
                if (errors.decryptedBy) setErrors((x) => ({ ...x, decryptedBy: undefined }));
              }}
              className="input"
              autoComplete="name"
              enterKeyHint="next"
              maxLength={80}
              placeholder="The person exporting, e.g. Maria Santos"
              aria-invalid={errors.decryptedBy ? true : undefined}
              aria-describedby={errors.decryptedBy ? `${ids.by}-err` : undefined}
            />
            {fieldError("decryptedBy", ids.by)}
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
            <button type="button" onClick={close} disabled={busy} className="btn-secondary">
              {done ? "Close" : "Cancel"}
            </button>
            <button type="submit" disabled={busy} aria-busy={busy} className="btn-primary">
              {busy ? (
                <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Preparing export…</>
              ) : (
                <><Download className="w-4 h-4" aria-hidden="true" /> Export &amp; download</>
              )}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
