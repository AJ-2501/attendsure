"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { AlertTriangle, CheckCircle2, Loader2, Lock, LogOut, UserRound } from "lucide-react";
import { buildStudentDetailsSchema, STUDENT_ID_EXAMPLE, studentIdField, type SectionCatalog, type StudentDetailsInput } from "@/lib/schemas";
import DepartmentSectionFields, { sectionFitsDepartment } from "@/components/DepartmentSectionFields";
import LockedValue from "@/components/LockedValue";
import { createClient } from "@/lib/supabase/client";
import { completeOnboardingAction } from "./actions";

type FormValues = StudentDetailsInput;

function Field({ id, label, hint, error, children }: { id: string; label: React.ReactNode; hint?: React.ReactNode; error?: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <label className="label" htmlFor={id}>{label}</label>
      {children}
      {error ? (
        <p id={`${id}-msg`} className="field-error flex items-center gap-1.5" role="alert">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {error}
        </p>
      ) : hint ? (
        <p id={`${id}-msg`} className="mt-1 text-xs text-[#4b6362]">{hint}</p>
      ) : null}
    </div>
  );
}

export default function OnboardingForm({
  email,
  googleName,
  event,
  eventId,
  next,
  sections,
}: {
  email: string | null;
  /** The Google account's name when it is a usable full name: shown read-only (the server uses it, not the form). */
  googleName: string | null;
  event: { id: string; name: string } | null;
  eventId: string | null;
  next: string | null;
  /** The sections students may pick (Admin → Sections). */
  sections: SectionCatalog;
}) {
  const router = useRouter();
  const [formError, setFormError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const schema = useMemo(() => buildStudentDetailsSchema(sections), [sections]);
  const {
    register,
    handleSubmit,
    setError,
    setFocus,
    setValue,
    getValues,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    mode: "onTouched",
    // Consent is never pre-ticked: it must be the student's own choice (Data Privacy Act of 2012).
    defaultValues: { fullName: googleName ?? "", studentId: "", section: "", department: "" },
  });
  const department = useWatch({ control, name: "department" }) ?? "";
  const section = useWatch({ control, name: "section" }) ?? "";
  const typedId = studentIdField.safeParse(useWatch({ control, name: "studentId" }) ?? "");

  function showFormError(msg: string) {
    setFormError(msg);
    requestAnimationFrame(() => document.getElementById("onboarding-error")?.focus());
  }

  async function onSubmit(values: FormValues) {
    setFormError(null);
    try {
      const r = await completeOnboardingAction({ ...values, eventId, next });
      if (r.ok) {
        setLeaving(true);
        router.replace(r.redirectTo);
        return;
      }
      if (r.redirectTo) {
        setLeaving(true);
        router.replace(r.redirectTo);
        return;
      }
      const fields = r.fields ?? {};
      const names = Object.keys(fields).filter((n) => n !== "form") as (keyof FormValues)[];
      for (const name of names) setError(name, { message: fields[name]?.[0] });
      if (names[0]) {
        setFormError(r.message);
        setFocus(names[0]);
      } else showFormError(r.message);
    } catch {
      showFormError("Can't reach the server. Check your connection and try again.");
    }
  }

  async function switchAccount() {
    setSwitching(true);
    try {
      await createClient().auth.signOut();
    } finally {
      // Hard navigation so nothing from this session survives into the next sign-in.
      window.location.replace(`/student/login${eventId ? `?event=${eventId}` : ""}`);
    }
  }

  const aria = (name: keyof FormValues, hasHint = false) => ({
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] || hasHint ? `${name}-msg` : undefined,
  });
  const busy = isSubmitting || leaving;

  return (
    <form
      onSubmit={handleSubmit(onSubmit, (errs) => {
        const first = Object.keys(errs)[0] as keyof FormValues | undefined;
        if (first) setFocus(first);
      })}
      className="flex flex-col gap-5"
      noValidate
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl border border-[#dce7e5] bg-white p-3.5">
        <span className="flex items-center gap-2 min-w-0 text-sm text-[#23403f]">
          <CheckCircle2 className="w-[18px] h-[18px] shrink-0 text-success-700" aria-hidden="true" />
          <span className="min-w-0">
            Signed in as <strong className="break-all">{email ?? "your Google account"}</strong>
          </span>
        </span>
        <button
          type="button"
          onClick={switchAccount}
          disabled={switching || busy}
          className="min-h-11 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600 hover:text-brand-700 disabled:opacity-60"
        >
          {switching ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <LogOut className="w-4 h-4" aria-hidden="true" />}
          Use another account
        </button>
      </div>

      {event && (
        <div className="rounded-2xl border border-brand-200 bg-brand-50 p-3.5 text-sm text-[#23403f]">
          You&apos;ll also be registered for <strong>{event.name}</strong> and get its QR pass right away.
        </div>
      )}

      <fieldset className="flex flex-col gap-4" disabled={busy}>
        <legend className="font-bold text-ink flex items-center gap-2 mb-1">
          <UserRound className="w-[18px] h-[18px] text-brand-600" aria-hidden="true" /> Your details
        </legend>
        {googleName ? (
          <div className="min-w-0">
            {/* Not a <label>: there's no control to focus. */}
            <p className="label inline-flex items-center gap-1.5">
              Full name <Lock className="w-3.5 h-3.5 text-[#4b6362]" aria-hidden="true" />
            </p>
            <LockedValue value={googleName} describedBy="fullName-msg" />
            {/* The form still holds (and validates/submits) the name. */}
            <input type="hidden" {...register("fullName")} />
            {errors.fullName?.message ? (
              <p id="fullName-msg" className="field-error flex items-center gap-1.5" role="alert">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {errors.fullName.message}
              </p>
            ) : (
              <p id="fullName-msg" className="mt-1 text-xs text-[#4b6362]">From your Google account. It appears on your QR pass and attendance records.</p>
            )}
          </div>
        ) : (
          <Field id="fullName" label="Full name" hint="Your Google account has no full name. Enter it as on your school records — it can't be changed later." error={errors.fullName?.message}>
            <input id="fullName" {...register("fullName")} {...aria("fullName", true)} autoComplete="name" enterKeyHint="next" maxLength={120} className="input bg-[#f3f7f6]" placeholder="First and last name" />
          </Field>
        )}
        <Field id="studentId" label="Student ID" hint={`10 digits, no dash — e.g. ${STUDENT_ID_EXAMPLE}`} error={errors.studentId?.message}>
          <input
            id="studentId"
            {...register("studentId")}
            {...aria("studentId", true)}
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="next"
            maxLength={12}
            spellCheck={false}
            className="input font-mono bg-[#f3f7f6]"
            placeholder={`e.g. ${STUDENT_ID_EXAMPLE}`}
          />
        </Field>
        <DepartmentSectionFields
          sections={sections}
          department={department}
          section={section}
          departmentProps={register("department", {
            // A section from the other college no longer fits: clear it so the student picks again.
            onChange: (e) => {
              if (!sectionFitsDepartment(sections, getValues("section"), e.target.value)) setValue("section", "");
            },
          })}
          sectionProps={register("section")}
          departmentError={errors.department?.message}
          sectionError={errors.section?.message}
          selectClassName="bg-[#f3f7f6]"
        />
      </fieldset>

      <div>
        <label htmlFor="consent" className="flex items-start gap-3 cursor-pointer rounded-[14px] border border-[#dce7e5] bg-[#f3f7f6] p-3.5">
          <input id="consent" type="checkbox" {...register("consent")} {...aria("consent")} disabled={busy} className="mt-0.5 w-[22px] h-[22px] shrink-0 accent-brand-600" />
          <span className="text-[13px] leading-relaxed text-[#23403f]">I agree that my name and student ID are stored encrypted and used only for attendance, per the Data Privacy Act of 2012.</span>
        </label>
        {errors.consent?.message && (
          <p id="consent-msg" className="field-error flex items-center gap-1.5" role="alert">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {errors.consent.message}
          </p>
        )}
      </div>

      <div role="note" className="flex items-start gap-2.5 rounded-2xl border border-warning-500/40 bg-warning-50 p-3.5 text-sm text-[#5c3a06]">
        <AlertTriangle className="w-[18px] h-[18px] shrink-0 mt-px text-warning-600" aria-hidden="true" />
        <span className="min-w-0 break-words">
          <strong>Double-check your Student ID — it will be permanently linked to your Google account.</strong>
          {typedId.success && (
            <>
              {" "}You&apos;re linking <span className="font-mono font-semibold">{typedId.data}</span>.
            </>
          )}
        </span>
      </div>

      {formError && (
        <div
          id="onboarding-error"
          role="alert"
          tabIndex={-1}
          className="flex items-start gap-2 text-sm text-danger-600 bg-danger-50 border border-danger-500/20 rounded-xl px-3 py-2.5 outline-none"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{formError}</span>
        </div>
      )}

      <button type="submit" disabled={busy} aria-busy={busy} className="btn-primary btn-lg w-full">
        {busy ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> {leaving ? "Opening your dashboard…" : "Saving your details…"}
          </>
        ) : event ? (
          "Complete registration & get QR pass"
        ) : (
          "Complete registration"
        )}
      </button>
    </form>
  );
}
