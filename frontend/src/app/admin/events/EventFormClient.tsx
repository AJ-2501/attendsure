"use client";
import { useEffect, useState } from "react";
import { useForm, type FieldErrors, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { DEFAULT_REQUIRED_FIELDS, STUDENT_ID_HINT, eventSchema, type EventInput } from "@/lib/schemas";
import { zonedLocalToUtc } from "@/lib/time";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2 } from "lucide-react";
import { unstable_rethrow, usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { clsx } from "clsx";

export type EventFormResult = { ok: boolean; error?: string; id?: string; fields?: Record<string, string[]> };

interface Props {
  defaultValues?: Partial<EventInput>;
  onSubmit: (data: EventInput) => Promise<EventFormResult>;
  submitLabel: string;
  cancelHref?: string;
}

const TZ_OPTIONS = [
  "Asia/Manila", "Asia/Singapore", "Asia/Kuala_Lumpur", "Asia/Jakarta",
  "Asia/Tokyo", "UTC", "America/New_York", "America/Los_Angeles", "Europe/London",
];

// Event start/end aren't asked for: the schema derives them from the time-in and time-out windows.
const DATETIME_FIELDS = [
  "registrationOpensAt", "registrationClosesAt",
  "timeInOpensAt", "timeInClosesAt", "timeOutOpensAt", "timeOutClosesAt",
] as const;
const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/** Fields in the order they appear on the page: focus and the error summary follow it. */
const FIELD_ORDER = [
  "name", "description", "venue", "organizer", "capacity", "status", "timezone",
  ...DATETIME_FIELDS, "timeInQrTtlMinutes", "timeOutQrTtlMinutes",
] as const;
const inPageOrder = (keys: string[]) =>
  [...keys].sort((a, b) => {
    const rank = (k: string) => ((FIELD_ORDER as readonly string[]).indexOf(k) + 1 || FIELD_ORDER.length + 1);
    return rank(a) - rank(b);
  }) as (keyof EventInput)[];

/**
 * Focus a field and bring it to the middle of the screen, clear of the sticky header and the sticky
 * save bar on phones (a plain focus() may leave it underneath either).
 */
function focusField(key: string) {
  const el = document.getElementById(key);
  if (!el) return;
  el.focus({ preventScroll: true });
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
}

const LABELS: Record<string, string> = {
  name: "Event name", description: "Description", venue: "Venue", organizer: "Organizer", timezone: "Time zone",
  registrationOpensAt: "Registration opens", registrationClosesAt: "Registration closes",
  timeInOpensAt: "Time-in opens", timeInClosesAt: "Time-in closes", timeOutOpensAt: "Time-out opens", timeOutClosesAt: "Time-out closes",
  timeInQrTtlMinutes: "Time-in QR validity", timeOutQrTtlMinutes: "Time-out QR validity", capacity: "Capacity",
  status: "Status",
};

/**
 * datetime-local inputs yield wall-clock "YYYY-MM-DDTHH:mm"; the schema needs UTC ISO.
 * Interpret them in the event's time zone before validating. Empty required dates get a clear message.
 */
const eventResolver: Resolver<EventInput> = async (values, ctx, opts) => {
  const v: Record<string, unknown> = { ...values };
  const missing: FieldErrors<EventInput> = {};
  for (const k of DATETIME_FIELDS) {
    const raw = v[k];
    if (raw === "" || raw === undefined || raw === null) {
      if (k.startsWith("timeOut")) v[k] = null;
      else (missing as Record<string, unknown>)[k] = { type: "required", message: "Select a date and time" };
    } else if (typeof raw === "string" && LOCAL_DT.test(raw)) {
      try {
        const formatted = raw.length > 16 ? raw.slice(0, 16) : raw;
        v[k] = zonedLocalToUtc(formatted, values.timezone);
      } catch {
        // invalid time zone: leave as-is so the schema reports it
      }
    }
  }
  const result = await (zodResolver(eventSchema) as unknown as Resolver<EventInput>)(v as EventInput, ctx, opts);
  if (Object.keys(missing).length) return { values: {}, errors: { ...result.errors, ...missing } };
  return result;
};

/** True for Next.js control-flow errors (e.g. a server action's redirect), which the router handles itself. */
function isNavigation(err: unknown) {
  try {
    unstable_rethrow(err);
    return false;
  } catch {
    return true;
  }
}

function F({ id, label, error, required, hint, children, className }: { id: string; label: string; error?: string; required?: boolean; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={clsx("min-w-0", className)}>
      <label className="label" htmlFor={id}>
        {label}
        {required && <span className="text-danger-600" aria-hidden="true"> *</span>}
      </label>
      {children}
      {error ? (
        <p id={`${id}-msg`} className="field-error flex items-center gap-1.5" role="alert"><AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {error}</p>
      ) : hint ? (
        <p id={`${id}-msg`} className="mt-1 text-xs text-[#4b6362]">{hint}</p>
      ) : null}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="card p-4 sm:p-6 flex flex-col gap-4 sm:gap-5">
      <div>
        <h2 className="font-bold text-ink">{title}</h2>
        {description && <p className="text-sm text-[#4b6362] mt-0.5">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export default function EventFormClient({ defaultValues, onSubmit, submitLabel, cancelHref = "/admin/events" }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const [serverError, setServerError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  // Creating an event redirects from the server action; keep the button busy while the router navigates.
  const [navigating, setNavigating] = useState(false);
  const [summaryKeys, setSummaryKeys] = useState<(keyof EventInput)[]>([]);

  const {
    register,
    handleSubmit,
    setError,
    getValues,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<EventInput>({
    resolver: eventResolver,
    mode: "onTouched",
    defaultValues: {
      // Every registered input starts as "" (not undefined), so an untouched form isn't counted as edited
      // ("You have unsaved changes!" on a brand-new event).
      name: "",
      description: "",
      venue: "",
      organizer: "",
      registrationOpensAt: "",
      registrationClosesAt: "",
      timeInOpensAt: "",
      timeInClosesAt: "",
      timeOutOpensAt: "",
      timeOutClosesAt: "",
      status: "draft",
      timezone: "Asia/Manila",
      timeInQrTtlMinutes: 15,
      timeOutQrTtlMinutes: 15,
      capacity: 500,
      allowTimeIn: true,
      allowTimeOut: true,
      requireTimeOut: true,
      // Registration rules aren't edited here any more: new events get the standard ones (edits keep the event's own).
      studentIdHint: STUDENT_ID_HINT,
      requiredFields: DEFAULT_REQUIRED_FIELDS,
      ...defaultValues,
    },
  });

  function onInvalid(errs: FieldErrors<EventInput>) {
    // Every invalid field at once (the schema reports them all), listed and focused in page order.
    const keys = inPageOrder(Object.keys(errs));
    setSummaryKeys(keys);
    // After the errors render, so the field's message is announced with it.
    if (keys[0]) requestAnimationFrame(() => focusField(keys[0]));
  }

  // Warn before closing or reloading the tab with unsaved edits.
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  // The saved confirmation fades after a few seconds.
  useEffect(() => {
    if (!justSaved) return;
    const t = setTimeout(() => setJustSaved(false), 6000);
    return () => clearTimeout(t);
  }, [justSaved]);

  async function submit(data: EventInput) {
    setServerError(null);
    setSummaryKeys([]);
    setJustSaved(false);
    const raw = getValues(); // the values as typed (data holds the UTC-converted copy)
    try {
      const result = await onSubmit(data);
      if (result.ok && result.id) {
        const editUrl = `/admin/events/${result.id}`;
        if (pathname !== editUrl) {
          // Fallback for actions that return instead of redirecting (createEventAction redirects itself).
          router.push(`${editUrl}?saved=1`);
          return;
        }
        // Saved in place: the saved values become the new baseline, so "unsaved" clears.
        reset(raw);
        setJustSaved(true);
        // The action's revalidatePath already re-rendered this page (header included). Only when the URL
        // still carries ?saved=1 (from creating the event) is a navigation needed, to drop it.
        if (new URLSearchParams(window.location.search).has("saved")) router.replace(editUrl, { scroll: false });
        return;
      }
      const fieldEntries = Object.entries(result.fields ?? {});
      for (const [k, msgs] of fieldEntries) {
        if (msgs?.[0]) setError(k as keyof EventInput, { message: msgs[0] });
      }
      const keys = inPageOrder(fieldEntries.map(([k]) => k));
      setSummaryKeys(keys);
      setServerError(result.error ?? "Could not save the event.");
      if (keys[0]) requestAnimationFrame(() => focusField(keys[0]));
      else requestAnimationFrame(() => document.getElementById("event-server-error")?.focus());
    } catch (err) {
      if (isNavigation(err)) {
        // The action redirected (event created): the router is already showing the new event.
        setNavigating(true);
        return;
      }
      setServerError("Could not save the event. Check your connection and try again.");
      requestAnimationFrame(() => document.getElementById("event-server-error")?.focus());
    }
  }

  const aria = (id: keyof EventInput, hasHint = false) => ({
    "aria-invalid": errors[id] ? true : undefined,
    "aria-describedby": errors[id] || hasHint ? `${id}-msg` : undefined,
  });

  const dt = (id: keyof EventInput, label: string, required = true, hint?: string) => (
    <F id={id} label={label} required={required} error={errors[id]?.message} hint={hint}>
      <input id={id} type="datetime-local" {...register(id)} {...aria(id, Boolean(hint))} className="input min-w-0" />
    </F>
  );

  const activeSummaryKeys = summaryKeys.filter((k) => errors[k]);

  return (
    <form method="post" onSubmit={handleSubmit(submit, onInvalid)} className="flex flex-col gap-4 sm:gap-6 max-w-3xl" noValidate>
      {activeSummaryKeys.length > 0 && (
        <div role="alert" tabIndex={-1} aria-labelledby="event-err-summary-title" className="scan-rejected text-sm outline-none">
          <p id="event-err-summary-title" className="font-bold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" /> Fix {activeSummaryKeys.length} field{activeSummaryKeys.length === 1 ? "" : "s"} to continue
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
            {activeSummaryKeys.map((k) => (
              <li key={k}>
                <button
                  type="button"
                  onClick={() => focusField(k)}
                  className="underline underline-offset-2 font-semibold hover:opacity-80 text-left"
                >
                  {LABELS[k] ?? k}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Section title="Event details">
        <F id="name" label="Event name" required error={errors.name?.message}>
          <input id="name" {...register("name")} {...aria("name")} maxLength={160} className="input" />
        </F>
        <F id="description" label="Description" error={errors.description?.message} hint="Shown on the public event page.">
          <textarea id="description" {...register("description")} {...aria("description", true)} maxLength={4000} rows={3} className="input min-h-24 resize-y" placeholder="What students should know or bring…" />
        </F>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <F id="venue" label="Venue" required error={errors.venue?.message}>
            <input id="venue" {...register("venue")} {...aria("venue")} maxLength={200} className="input" placeholder="STASCY, Gymnasium, Auditorium, ..." />
          </F>
          <F id="organizer" label="Organizer" error={errors.organizer?.message}>
            <input id="organizer" {...register("organizer")} {...aria("organizer")} maxLength={160} className="input" placeholder="College of Nursing and Pharmacy" />
          </F>
          <F id="capacity" label="Capacity" required error={errors.capacity?.message} hint="Maximum number of registrations.">
            <input id="capacity" type="number" inputMode="numeric" min={1} max={100000} {...register("capacity")} {...aria("capacity", true)} className="input" />
          </F>
          <F id="status" label="Status" required error={errors.status?.message} hint="Only published events are visible to students.">
            <div className="relative">
              <select id="status" {...register("status")} {...aria("status", true)} className="input appearance-none pr-9">
                <option value="draft">Draft</option>
                <option value="published">Published</option>
                {/* Only shown for events that were cancelled before, so editing them doesn't silently change status. */}
                {defaultValues?.status === "cancelled" && <option value="cancelled">Cancelled</option>}
              </select>
              <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />
            </div>
          </F>
        </div>
      </Section>

      <Section
        title="Schedule"
        description="Enter times in the event's time zone. The event runs from when time-in opens until the last attendance window closes."
      >
        <F id="timezone" label="Time zone" error={errors.timezone?.message}>
          <div className="relative">
            <select id="timezone" {...register("timezone")} {...aria("timezone")} className="input appearance-none pr-9">
              {TZ_OPTIONS.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
            </select>
            <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />
          </div>
        </F>
        <fieldset className="min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#eef4f3]">
          <legend className="sr-only">Registration window</legend>
          {dt("registrationOpensAt", "Registration opens")}
          {dt("registrationClosesAt", "Registration closes")}
        </fieldset>
        <fieldset className="min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#eef4f3]">
          <legend className="sr-only">Time-in window</legend>
          {dt("timeInOpensAt", "Time-in opens")}
          {dt("timeInClosesAt", "Time-in closes")}
        </fieldset>
        <fieldset className="min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#eef4f3]">
          <legend className="sr-only">Time-out window</legend>
          {dt("timeOutOpensAt", "Time-out opens", false)}
          {dt("timeOutClosesAt", "Time-out closes", false)}
        </fieldset>
      </Section>

      <Section title="Attendance" description="Students time in and time out with a QR pass; both are needed for complete attendance.">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <F id="timeInQrTtlMinutes" label="Time-in QR valid for (minutes)" required error={errors.timeInQrTtlMinutes?.message}>
            <input id="timeInQrTtlMinutes" type="number" inputMode="numeric" min={1} max={1440} {...register("timeInQrTtlMinutes")} {...aria("timeInQrTtlMinutes")} className="input" />
          </F>
          <F id="timeOutQrTtlMinutes" label="Time-out QR valid for (minutes)" required error={errors.timeOutQrTtlMinutes?.message}>
            <input id="timeOutQrTtlMinutes" type="number" inputMode="numeric" min={1} max={1440} {...register("timeOutQrTtlMinutes")} {...aria("timeOutQrTtlMinutes")} className="input" />
          </F>
        </div>
      </Section>

      {serverError && <div id="event-server-error" role="alert" tabIndex={-1} className="scan-rejected text-sm font-semibold outline-none">{serverError}</div>}

      {/* Sticky action bar: stays above the mobile tab bar, inline on desktop. */}
      <div className="sticky bottom-[calc(5.25rem+env(safe-area-inset-bottom))] lg:bottom-4 z-10 -mx-4 sm:mx-0 px-4 py-3 sm:p-3 bg-white/95 backdrop-blur border-y sm:border border-[#dce7e5] sm:rounded-2xl shadow-[0_-4px_16px_rgb(11_46_47/0.06)] flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2">
        {/* Save status: full width above the buttons on phones, beside them on larger screens. */}
        <p role="status" aria-live="polite" className="order-first sm:order-last w-full sm:w-auto empty:hidden text-sm font-semibold">
          {isDirty && !isSubmitting ? (
            <span className="inline-flex items-center gap-2 text-[#8a5300]">
              <span className="w-2 h-2 rounded-full bg-warning-500 shrink-0" aria-hidden="true" /> You have unsaved changes!
            </span>
          ) : justSaved && !isDirty ? (
            <span className="inline-flex items-center gap-1.5 text-success-700 animate-fade-up">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" /> Your changes have been saved.
            </span>
          ) : null}
        </p>
        <Link href={cancelHref} className="btn-secondary btn-lg flex-1 sm:flex-none">Cancel</Link>
        <button type="submit" disabled={isSubmitting || navigating} className="btn-primary btn-lg flex-[2] sm:flex-none sm:min-w-44">
          {isSubmitting || navigating ? <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Saving…</> : submitLabel}
        </button>
      </div>
    </form>
  );
}
