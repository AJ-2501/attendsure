"use client";
import { AlertTriangle, CheckCircle2, ChevronDown } from "lucide-react";
import { clsx } from "clsx";
import { DEPARTMENTS, isDepartment, sectionGroupsFor, sectionsOf, yearLevelFromSection, type SectionCatalog } from "@/lib/schemas";

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & { ref?: React.Ref<HTMLSelectElement> };

/** True if the section can stay selected after switching to `department` (else the form should clear it). */
export const sectionFitsDepartment = (sections: SectionCatalog, section: string | null | undefined, department: string | null | undefined) =>
  Boolean(section) && sectionsOf(sections, department).includes(section!);

function Message({ id, error, children }: { id: string; error?: string; children?: React.ReactNode }) {
  if (error) {
    return (
      <p id={id} className="field-error flex items-center gap-1.5" role="alert">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {error}
      </p>
    );
  }
  return children ? (
    <p id={id} className="mt-1 text-xs text-[#4b6362] flex items-center gap-1.5" aria-live="polite">
      {children}
    </p>
  ) : null;
}

/**
 * Two-step, dependent pickers shared by every student-details form:
 * 1. College / department, then 2. "Year level & section" (grouped by year, disabled until a college is chosen).
 * The sections come from Admin → Sections (only the active ones are passed in).
 * The year level is never asked for: it follows from the section (a hidden input carries it for plain forms).
 */
export default function DepartmentSectionFields({
  sections,
  idPrefix = "",
  department,
  section,
  departmentProps,
  sectionProps,
  departmentError,
  sectionError,
  yearLevelName,
  selectClassName,
}: {
  /** The sections students may pick (activeSections of the catalog). */
  sections: SectionCatalog;
  idPrefix?: string;
  /** Current values, used to build the section list and show the derived year level. */
  department: string;
  section: string;
  /** Spread onto each <select> (react-hook-form `register(...)`, or name/value/onChange for plain forms). */
  departmentProps: SelectProps;
  sectionProps: SelectProps;
  departmentError?: string;
  sectionError?: string;
  /** Name of a hidden input carrying the derived year level, for forms posted as FormData. */
  yearLevelName?: string;
  selectClassName?: string;
}) {
  const deptId = `${idPrefix}department`;
  const secId = `${idPrefix}section`;
  const hasDept = isDepartment(department);
  const year = section ? yearLevelFromSection(sections, section) : null;
  const selectClass = clsx("input appearance-none pr-9", selectClassName);
  const chevron = <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />;

  return (
    <div className="flex flex-col gap-4">
      <div className="min-w-0">
        <label className="label" htmlFor={deptId}>College / department</label>
        <div className="relative">
          <select
            id={deptId}
            {...departmentProps}
            aria-invalid={departmentError ? true : undefined}
            aria-describedby={departmentError ? `${deptId}-msg` : undefined}
            className={selectClass}
          >
            <option value="" disabled>Select college/department…</option>
            {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          {chevron}
        </div>
        <Message id={`${deptId}-msg`} error={departmentError} />
      </div>

      <div className="min-w-0">
        <label className={clsx("label", !hasDept && "text-[#7a9391]")} htmlFor={secId}>Year level &amp; section</label>
        <div className="relative">
          <select
            id={secId}
            {...sectionProps}
            disabled={!hasDept || sectionProps.disabled}
            aria-invalid={sectionError ? true : undefined}
            aria-describedby={`${secId}-msg`}
            className={selectClass}
          >
            <option value="" disabled>{hasDept ? "Select year level & section…" : "Select college/department first…"}</option>
            {hasDept &&
              sectionGroupsFor(sections, department).map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.sections.map((s) => <option key={s} value={s}>{s}</option>)}
                </optgroup>
              ))}
          </select>
          {chevron}
        </div>
        <Message id={`${secId}-msg`} error={sectionError}>
          {year ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-success-700" aria-hidden="true" />
              <span>Year level: <strong className="font-semibold text-[#23403f]">{year}</strong> (set from your section)</span>
            </>
          ) : hasDept ? (
            "Your year level is set automatically from your section."
          ) : (
            "Choose your college first to see its sections."
          )}
        </Message>
        {yearLevelName && <input type="hidden" name={yearLevelName} value={year ?? ""} />}
      </div>
    </div>
  );
}
