"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { clsx } from "clsx";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Eye, EyeOff, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { DEPARTMENTS, normalizeSection, suggestSectionCode, swapSectionPrefix, YEAR_LEVELS, type Department, type YearLevel } from "@/lib/schemas";
import type { AdminSectionRow } from "@/lib/services/sections";
import { addSectionAction, deleteSectionAction, setSectionActiveAction, updateSectionAction, type SectionActionResult } from "./actions";

type Fields = Extract<SectionActionResult, { ok: false }>["fields"];
type Notice = { ok: boolean; text: string };

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const usageText = (s: AdminSectionRow) =>
  s.students + s.registrations ? `${plural(s.students, "student")} · ${plural(s.registrations, "registration")}` : "Not used yet";

const Chevron = () => (
  <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />
);

/** Focus a text field with the cursor after its value (the prefix is filled in: the admin types what follows). */
function focusAtEnd(id: string) {
  requestAnimationFrame(() => {
    const input = document.getElementById(id) as HTMLInputElement | null;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="field-error flex items-center gap-1.5" role="alert">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {message}
    </p>
  );
}

/**
 * Admin → Sections. Add a section to a college and year level, rename it or move it to another year
 * (students and registrations that use it follow), hide it from students, or delete it while unused.
 */
export default function SectionsManager({ sections }: { sections: AdminSectionRow[] }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [deleting, setDeleting] = useState<AdminSectionRow | null>(null);
  // The section just added, highlighted in its year's list for a few seconds.
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [addTarget, setAddTarget] = useState<{ department: Department | ""; yearLevel: YearLevel | "" }>({ department: "", yearLevel: "" });

  // Notices clear themselves; a newer one restarts the timer.
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (!justAdded) return;
    const t = window.setTimeout(() => setJustAdded(null), 5000);
    return () => window.clearTimeout(t);
  }, [justAdded]);

  function addTo(department: Department, yearLevel: YearLevel) {
    setAddTarget({ department, yearLevel });
    document.getElementById("s-code")?.scrollIntoView({ behavior: "smooth", block: "center" });
    focusAtEnd("s-code");
  }

  return (
    <>
      <AddSectionForm sections={sections} target={addTarget} onTargetChange={setAddTarget} onNotice={setNotice} onAdded={setJustAdded} />

      {DEPARTMENTS.map((department) => {
        const inCollege = sections.filter((s) => s.department === department);
        return (
          <section key={department} className="card overflow-hidden" aria-labelledby={`college-${department}`}>
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#dce7e5] flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <h2 id={`college-${department}`} className="font-bold text-ink">{department}</h2>
              <span className="text-xs text-[#4b6362]">{plural(inCollege.length, "section")}</span>
            </div>
            {YEAR_LEVELS.map((yearLevel) => {
              const list = inCollege.filter((s) => s.yearLevel === yearLevel);
              return (
                <div key={yearLevel} className="border-b last:border-b-0 border-[#eef4f3]">
                  <div className="flex items-center justify-between gap-2 pl-4 sm:pl-5 pr-2 pt-2 bg-[#f8fbfa]">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#4b6362]">
                      {yearLevel} <span className="font-semibold normal-case tracking-normal">· {list.length}</span>
                    </h3>
                    <button type="button" onClick={() => addTo(department, yearLevel)} className="btn-ghost btn-sm min-h-11 text-brand-700" aria-label={`Add a section to ${department}, ${yearLevel}`}>
                      <Plus className="w-4 h-4" aria-hidden="true" /> Add
                    </button>
                  </div>
                  {list.length === 0 ? (
                    <p className="px-4 sm:px-5 pb-3 text-sm text-[#7a9391] bg-[#f8fbfa]">No sections yet.</p>
                  ) : (
                    <ul className="divide-y divide-[#eef4f3]">
                      {list.map((s) => (
                        <SectionRow key={s.id} section={s} sections={sections} highlight={s.code === justAdded} onNotice={setNotice} onDelete={() => setDeleting(s)} />
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}

      <DeleteSectionDialog section={deleting} onClose={() => setDeleting(null)} onNotice={setNotice} />

      {/* Outcome of the last change, above the mobile tab bar. */}
      <div aria-live="polite" role="status" className="fixed inset-x-4 bottom-[calc(6.5rem+env(safe-area-inset-bottom))] lg:bottom-6 z-30 flex justify-center pointer-events-none">
        {notice && (
          <p
            className={clsx(
              "pointer-events-auto max-w-md w-full sm:w-auto flex items-start gap-2 rounded-2xl px-4 py-3 text-sm font-semibold shadow-lg animate-fade-up",
              notice.ok ? "bg-ink text-white" : "bg-danger-600 text-white",
            )}
          >
            {notice.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />}
            <span className="flex-1 break-words">{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="-my-2 -mr-2 w-11 h-11 shrink-0 flex items-center justify-center rounded-xl hover:bg-white/10" aria-label="Dismiss">
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </p>
        )}
      </div>
    </>
  );
}

type Target = { department: Department | ""; yearLevel: YearLevel | "" };

function AddSectionForm({
  sections,
  target,
  onTargetChange,
  onNotice,
  onAdded,
}: {
  sections: AdminSectionRow[];
  target: Target;
  onTargetChange: (t: Target) => void;
  onNotice: (n: Notice) => void;
  /** Called with the new section's name, so the list can highlight it. */
  onAdded: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  // Confirmation shown in the form itself, where the admin is looking (kept until the next add).
  const [added, setAdded] = useState<{ code: string; text: string } | null>(null);
  const [fields, setFields] = useState<Fields>({});
  const [pending, start] = useTransition();
  const suggestion = suggestSectionCode(sections, target.department, target.yearLevel);

  // A new college or year (from the selects or a year's "Add" button) moves the name to its prefix:
  // "BSN-1H" becomes "BSN-2H", a blank name becomes "BSN-2", a custom name is left alone.
  // Adjusted while rendering (not in an effect), so the field never shows the stale prefix.
  const [prevTarget, setPrevTarget] = useState(target);
  if (prevTarget !== target) {
    setPrevTarget(target);
    setCode(swapSectionPrefix(code, suggestSectionCode(sections, prevTarget.department, prevTarget.yearLevel).prefix, suggestion.prefix));
    setFields((f) => ({ ...f, code: undefined }));
  }
  const typed = normalizeSection(code);
  const onlyPrefix = Boolean(suggestion.prefix) && typed === suggestion.prefix;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (onlyPrefix) {
      setFields((f) => ({ ...f, code: `Add the section letter after ${suggestion.prefix}, e.g. ${suggestion.prefix}${suggestion.next ?? "A"}` }));
      focusAtEnd("s-code");
      return;
    }
    setAdded(null);
    start(async () => {
      const r = await addSectionAction({ department: target.department, yearLevel: target.yearLevel, code });
      if (r.ok) {
        // College and year stay selected and the prefix is filled in again, so the next letter is all that's left to type.
        const addedCode = normalizeSection(code);
        setCode(suggestion.prefix);
        setFields({});
        setAdded({ code: addedCode, text: r.message });
        onAdded(addedCode);
        focusAtEnd("s-code");
      } else {
        setFields(r.fields ?? {});
        if (!r.fields) onNotice({ ok: false, text: r.error });
        const first = r.fields?.department ? "s-department" : r.fields?.yearLevel ? "s-year" : "s-code";
        document.getElementById(first)?.focus();
      }
    });
  }

  return (
    <form onSubmit={submit} className="card p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 lg:items-start" noValidate aria-labelledby="add-section-title">
      <h2 id="add-section-title" className="sm:col-span-2 lg:col-span-12 font-bold text-ink flex items-center gap-2">
        <Plus className="w-4 h-4 text-brand-600" aria-hidden="true" /> Add a section
      </h2>
      <div className="min-w-0 lg:col-span-4">
        <label htmlFor="s-department" className="label">College / department</label>
        <div className="relative">
          <select
            id="s-department"
            value={target.department}
            onChange={(e) => {
              onTargetChange({ ...target, department: e.target.value as Department | "" });
              setFields((f) => ({ ...f, department: undefined }));
            }}
            className="input appearance-none pr-9"
            aria-invalid={fields?.department ? true : undefined}
            aria-describedby={fields?.department ? "s-department-err" : undefined}
          >
            <option value="" disabled>Select college…</option>
            {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <Chevron />
        </div>
        <FieldError id="s-department-err" message={fields?.department} />
      </div>
      <div className="min-w-0 lg:col-span-3">
        <label htmlFor="s-year" className="label">Year level</label>
        <div className="relative">
          <select
            id="s-year"
            value={target.yearLevel}
            onChange={(e) => {
              onTargetChange({ ...target, yearLevel: e.target.value as YearLevel | "" });
              setFields((f) => ({ ...f, yearLevel: undefined }));
            }}
            className="input appearance-none pr-9"
            aria-invalid={fields?.yearLevel ? true : undefined}
            aria-describedby={fields?.yearLevel ? "s-year-err" : undefined}
          >
            <option value="" disabled>Select year…</option>
            {YEAR_LEVELS.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <Chevron />
        </div>
        <FieldError id="s-year-err" message={fields?.yearLevel} />
      </div>
      <div className="min-w-0 lg:col-span-3">
        <label htmlFor="s-code" className="label">Section name</label>
        <input
          id="s-code"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
            setFields((f) => ({ ...f, code: undefined }));
          }}
          className="input font-mono uppercase"
          placeholder={target.department && target.yearLevel ? "e.g. BSN-1H" : "Pick a college and year first"}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          enterKeyHint="done"
          maxLength={40}
          aria-invalid={fields?.code ? true : undefined}
          aria-describedby={fields?.code ? "s-code-err" : "s-code-hint"}
        />
        {fields?.code ? (
          <FieldError id="s-code-err" message={fields.code} />
        ) : (
          <div id="s-code-hint" className="mt-1 text-xs text-[#4b6362] flex flex-wrap items-center gap-x-1.5">
            {suggestion.prefix ? (
              <>
                <span>Type the letter after {suggestion.prefix}.</span>
                {suggestion.next && typed !== suggestion.prefix + suggestion.next && (
                  <button
                    type="button"
                    onClick={() => {
                      setCode(suggestion.prefix + suggestion.next);
                      focusAtEnd("s-code");
                    }}
                    className="min-h-11 -my-3 px-1 font-semibold text-brand-700 underline underline-offset-2 hover:text-brand-800"
                  >
                    Use {suggestion.prefix + suggestion.next}
                  </button>
                )}
              </>
            ) : (
              <span>Filled in from the college and year. Must be unique.</span>
            )}
          </div>
        )}
      </div>
      <div className="sm:col-span-2 lg:col-span-2 lg:pt-[1.6rem]">
        <button type="submit" disabled={pending} className="btn-primary w-full min-h-11">
          {pending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
          {pending ? "Adding…" : "Add section"}
        </button>
      </div>
      {/* Always rendered, so screen readers announce the message when it appears. */}
      <div role="status" aria-live="polite" className="sm:col-span-2 lg:col-span-12 empty:hidden">
        {added && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 rounded-2xl border border-success-500/30 bg-success-50 px-3.5 py-2.5 text-sm text-success-700 motion-safe:animate-fade-up">
            <p className="flex items-start gap-2 flex-1 min-w-0 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="break-words">{added.text}</span>
            </p>
            <div className="flex items-center gap-1 shrink-0 -my-1.5 sm:-mr-1.5">
              <button
                type="button"
                onClick={() => {
                  const id = sections.find((x) => x.code === added.code)?.id;
                  const row = id ? document.getElementById(`section-row-${id}`) : null;
                  row?.scrollIntoView({ behavior: "smooth", block: "center" });
                  row?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
                  onAdded(added.code);
                }}
                className="btn-ghost btn-sm min-h-11 text-success-700 hover:bg-success-500/10"
              >
                Show in list
              </button>
              <button type="button" onClick={() => setAdded(null)} className="btn-ghost w-11 h-11 p-0 text-success-700 hover:bg-success-500/10" aria-label="Dismiss message">
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>
    </form>
  );
}

function SectionRow({
  section: s,
  sections,
  highlight = false,
  onNotice,
  onDelete,
}: {
  section: AdminSectionRow;
  sections: AdminSectionRow[];
  /** Just added: tinted for a moment so it is easy to spot. */
  highlight?: boolean;
  onNotice: (n: Notice) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [code, setCode] = useState(s.code);
  const [yearLevel, setYearLevel] = useState<YearLevel>(s.yearLevel);
  const [fields, setFields] = useState<Fields>({});
  const [pending, start] = useTransition();
  const used = s.students + s.registrations;
  const idp = `sec-${s.id}`;

  function openEdit() {
    setCode(s.code);
    setYearLevel(s.yearLevel);
    setFields({});
    setEditing(true);
    requestAnimationFrame(() => document.getElementById(`${idp}-code`)?.focus());
  }

  function closeEdit() {
    setEditing(false);
    requestAnimationFrame(() => document.getElementById(`${idp}-edit`)?.focus());
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await updateSectionAction(s.id, { code, yearLevel });
      if (r.ok) {
        setEditing(false);
        onNotice({ ok: true, text: r.message });
      } else {
        setFields(r.fields ?? {});
        if (!r.fields) onNotice({ ok: false, text: r.error });
      }
    });
  }

  function toggle() {
    start(async () => {
      const r = await setSectionActiveAction(s.id, s.code, !s.active);
      onNotice(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
    });
  }

  if (editing) {
    return (
      <li className="px-4 sm:px-5 py-3 bg-brand-50/40">
        <form onSubmit={save} className="grid grid-cols-1 sm:grid-cols-12 gap-3 sm:items-start" noValidate aria-label={`Edit ${s.code}`}>
          <div className="min-w-0 sm:col-span-5">
            <label htmlFor={`${idp}-code`} className="label">Section name</label>
            <input
              id={`${idp}-code`}
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                setFields((f) => ({ ...f, code: undefined }));
              }}
              className="input font-mono uppercase"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={40}
              aria-invalid={fields?.code ? true : undefined}
              aria-describedby={fields?.code ? `${idp}-code-err` : undefined}
            />
            <FieldError id={`${idp}-code-err`} message={fields?.code} />
          </div>
          <div className="min-w-0 sm:col-span-4">
            <label htmlFor={`${idp}-year`} className="label">Year level</label>
            <div className="relative">
              <select
                id={`${idp}-year`}
                value={yearLevel}
                onChange={(e) => {
                  const next = e.target.value as YearLevel;
                  // A name on this year's prefix follows the move ("BSN-1A" → "BSN-2A"); a custom name stays.
                  const prefixOf = (y: YearLevel) => suggestSectionCode(sections, s.department, y).prefix;
                  setCode((c) => swapSectionPrefix(c, prefixOf(yearLevel), prefixOf(next)));
                  setYearLevel(next);
                }}
                className="input appearance-none pr-9"
              >
                {YEAR_LEVELS.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
              <Chevron />
            </div>
            <FieldError id={`${idp}-year-err`} message={fields?.yearLevel} />
          </div>
          <div className="sm:col-span-3 flex gap-2 sm:pt-[1.6rem]">
            <button type="submit" disabled={pending} className="btn-primary flex-1 min-h-11">
              {pending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />} Save
            </button>
            <button type="button" onClick={closeEdit} disabled={pending} className="btn-secondary w-11 h-11 p-0 shrink-0" aria-label="Cancel editing">
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          {used > 0 && (
            <p className="sm:col-span-12 text-xs text-[#4b6362]">
              Saving also updates the {plural(s.students, "student")} and {plural(s.registrations, "registration")} that use {s.code}, so filters and reports keep matching them.
            </p>
          )}
        </form>
      </li>
    );
  }

  return (
    <li
      id={`section-row-${s.id}`}
      className={clsx(
        "pl-4 sm:pl-5 pr-2 py-1.5 flex items-center gap-2 min-h-14 motion-safe:transition-colors motion-safe:duration-700",
        highlight ? "bg-success-50" : !s.active && "bg-[#f8fbfa]",
      )}
    >
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={clsx("font-mono font-bold break-all", s.active ? "text-ink" : "text-[#7a9391]")}>{s.code}</span>
          {!s.active && <span className="badge badge-gray">Hidden from students</span>}
          {highlight && <span className="badge badge-green">New</span>}
        </div>
        <p className="text-xs text-[#4b6362]">{usageText(s)}</p>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button id={`${idp}-edit`} type="button" onClick={openEdit} disabled={pending} className="btn-ghost w-11 h-11 p-0" aria-label={`Edit ${s.code}`} title="Edit">
          <Pencil className="w-[18px] h-[18px]" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={toggle}
          disabled={pending}
          className="btn-ghost w-11 h-11 p-0"
          aria-label={s.active ? `Hide ${s.code} from students` : `Show ${s.code} to students`}
          title={s.active ? "Hide from students" : "Show to students"}
        >
          {pending ? <Loader2 className="w-[18px] h-[18px] animate-spin" aria-hidden="true" /> : s.active ? <EyeOff className="w-[18px] h-[18px]" aria-hidden="true" /> : <Eye className="w-[18px] h-[18px]" aria-hidden="true" />}
        </button>
        <button type="button" onClick={onDelete} disabled={pending} className="btn-ghost w-11 h-11 p-0 text-danger-600 hover:bg-danger-50" aria-label={`Delete ${s.code}`} title="Delete">
          <Trash2 className="w-[18px] h-[18px]" aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}

/** Deletes an unused section; one in use can only be hidden (its past records keep it), and the dialog offers that instead. */
function DeleteSectionDialog({ section: s, onClose, onNotice }: { section: AdminSectionRow | null; onClose: () => void; onNotice: (n: Notice) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const used = s ? s.students + s.registrations > 0 : false;

  useEffect(() => {
    const d = dialogRef.current;
    if (s && d && !d.open) {
      setError(null);
      d.showModal();
    }
  }, [s]);

  function close() {
    if (pending) return;
    dialogRef.current?.close();
  }

  function run(action: () => Promise<SectionActionResult>) {
    start(async () => {
      const r = await action();
      if (r.ok) {
        dialogRef.current?.close();
        onNotice({ ok: true, text: r.message });
      } else setError(r.error);
    });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="del-section-title"
      onClose={onClose}
      onCancel={(e) => pending && e.preventDefault()}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-[24px] p-0 bg-white text-ink shadow-2xl backdrop:bg-ink/60 backdrop:backdrop-blur-sm"
      onClick={(e) => e.target === dialogRef.current && close()}
    >
      {s && (
        <div className="p-5 sm:p-6 flex flex-col gap-4">
          <div className="flex items-start gap-3">
            <span className={clsx("w-11 h-11 rounded-full flex items-center justify-center shrink-0", used ? "bg-warning-50 text-warning-600" : "bg-danger-50 text-danger-600")}>
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id="del-section-title" className="text-lg font-bold">{used ? `${s.code} is in use` : `Delete ${s.code}?`}</h2>
              <p className="text-sm text-[#4b6362]">{s.department} · {s.yearLevel}</p>
            </div>
            <button type="button" onClick={close} disabled={pending} className="btn-ghost w-11 h-11 p-0 -mr-2 -mt-2" aria-label="Close">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {used ? (
            <div className="rounded-2xl bg-warning-50 border border-warning-500/40 p-3.5 text-sm text-[#5c3a06]">
              {plural(s.students, "student")} and {plural(s.registrations, "registration")} use this section, so it can&apos;t be deleted without breaking their records.
              {s.active ? " Hide it instead: students can no longer pick it, and past attendance keeps it." : " It is already hidden from students."}
            </div>
          ) : (
            <div className="rounded-2xl bg-danger-50 border border-danger-500/20 p-3.5 text-sm text-[#7a1f12]">
              No student or registration uses this section. It will be removed from every list. The deletion is recorded in the audit log.
            </div>
          )}

          {error && <p role="alert" className="text-sm font-semibold text-danger-600">{error}</p>}

          <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
            <button type="button" onClick={close} disabled={pending} className="btn-secondary btn-lg">{used && !s.active ? "Close" : "Cancel"}</button>
            {!used ? (
              <button type="button" onClick={() => run(() => deleteSectionAction(s.id, s.code))} disabled={pending} className="btn-danger btn-lg">
                {pending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Trash2 className="w-4 h-4" aria-hidden="true" />}
                {pending ? "Deleting…" : "Delete section"}
              </button>
            ) : s.active ? (
              <button type="button" onClick={() => run(() => setSectionActiveAction(s.id, s.code, false))} disabled={pending} className="btn-primary btn-lg">
                {pending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <EyeOff className="w-4 h-4" aria-hidden="true" />}
                {pending ? "Hiding…" : "Hide from students"}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </dialog>
  );
}
