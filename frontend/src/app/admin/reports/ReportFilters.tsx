"use client";
import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { clsx } from "clsx";
import { ChevronDown, Filter, Loader2, X } from "lucide-react";
import { DEPARTMENTS, YEAR_LEVELS, type Department, type SectionCatalog, type YearLevel } from "@/lib/schemas";
import {
  hasActiveFilters,
  NO_PARTICIPANT_FILTERS,
  participantsQuery,
  sameFilters,
  sectionAfterDepartmentChange,
  sectionAfterYearLevelChange,
  sectionGroupsFor,
  type ParticipantFilterValues,
} from "@/lib/participant-filters";

interface Props {
  /** Every section, inactive ones included (past registrations may use them). */
  sections: SectionCatalog;
  events: { id: string; name: string }[];
  activeEventId: string;
  department: Department | "";
  yearLevel: YearLevel | "";
  section: string;
}

const Chevron = () => (
  <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />
);

/**
 * Reports filters, laid out like the Participants filters. Changes are staged and only take effect on
 * "Apply filters" (or Enter); "Clear" resets and applies straight away. The college and year level
 * narrow the section list, and clear a chosen section that no longer fits.
 */
export default function ReportFilters({ sections, events, activeEventId, department, yearLevel, section }: Props) {
  const inactive = new Set(sections.filter((s) => !s.active).map((s) => s.code));
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  const [selectedEvent, setSelectedEvent] = useState(activeEventId);
  const [departmentFilter, setDepartmentFilter] = useState<Department | "">(department);
  const [yearLevelFilter, setYearLevelFilter] = useState<YearLevel | "">(yearLevel);
  const [sectionFilter, setSectionFilter] = useState(section);

  const applied: ParticipantFilterValues = { ...NO_PARTICIPANT_FILTERS, department, yearLevel, section };
  const staged: ParticipantFilterValues = { ...NO_PARTICIPANT_FILTERS, department: departmentFilter, yearLevel: yearLevelFilter, section: sectionFilter };
  const dirty = selectedEvent !== activeEventId || !sameFilters(staged, applied);
  const showDirtyNote = dirty && !pending;
  const canClear = hasActiveFilters(applied) || hasActiveFilters(staged);

  function go(eventId: string, f: ParticipantFilterValues) {
    startTransition(() => {
      router.push(`${pathname}?${participantsQuery(eventId, f)}`);
    });
  }

  function clearAll() {
    setDepartmentFilter("");
    setYearLevelFilter("");
    setSectionFilter("");
    go(selectedEvent, NO_PARTICIPANT_FILTERS);
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go(selectedEvent, staged);
      }}
      aria-busy={pending}
      aria-label="Report filters"
      className="card p-3 sm:p-4 grid grid-cols-2 lg:grid-cols-12 gap-3 items-end"
    >
      <div className="col-span-2 lg:col-span-9 min-w-0">
        <label htmlFor="r-event" className="label">Event</label>
        <div className="relative">
          <select id="r-event" name="event" value={selectedEvent} onChange={(e) => setSelectedEvent(e.target.value)} className="input appearance-none pr-9">
            {events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <Chevron />
        </div>
      </div>
      <div className="col-span-2 lg:col-span-3 flex gap-2">
        <button
          type="submit"
          disabled={pending || !dirty}
          className={clsx(
            "btn-primary flex-1 flex items-center justify-center gap-1.5 whitespace-nowrap transition-shadow",
            dirty && !pending && "ring-2 ring-brand-300 ring-offset-2",
          )}
        >
          {pending ? (
            <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Filtering…</>
          ) : (
            <><Filter className="w-4 h-4" aria-hidden="true" /> Apply filters</>
          )}
        </button>
        {canClear && (
          <button type="button" onClick={clearAll} disabled={pending} className="btn-ghost shrink-0 gap-1.5 text-[#4b6362]" aria-label="Clear all filters">
            <X className="w-4 h-4" aria-hidden="true" /> Clear
          </button>
        )}
      </div>

      <div className="col-span-2 lg:col-span-4 min-w-0">
        <label htmlFor="r-department" className="label">College / department</label>
        <div className="relative">
          <select
            id="r-department"
            name="department"
            value={departmentFilter}
            onChange={(e) => {
              const next = e.target.value as Department | "";
              setDepartmentFilter(next);
              setSectionFilter((s) => sectionAfterDepartmentChange(sections, s, next));
            }}
            className="input appearance-none pr-9"
          >
            <option value="">All College / Department</option>
            {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <Chevron />
        </div>
      </div>
      <div className="min-w-0 lg:col-span-4">
        <label htmlFor="r-year" className="label">Year level</label>
        <div className="relative">
          <select
            id="r-year"
            name="yearLevel"
            value={yearLevelFilter}
            onChange={(e) => {
              const next = e.target.value as YearLevel | "";
              setYearLevelFilter(next);
              setSectionFilter((s) => sectionAfterYearLevelChange(sections, s, next));
            }}
            className="input appearance-none pr-9"
          >
            <option value="">All year levels</option>
            {YEAR_LEVELS.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <Chevron />
        </div>
      </div>
      <div className="min-w-0 lg:col-span-4">
        <label htmlFor="r-section" className="label">Section</label>
        <div className="relative">
          <select id="r-section" name="section" value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)} className="input appearance-none pr-9">
            <option value="">All sections</option>
            {sectionGroupsFor(sections, departmentFilter, yearLevelFilter).map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.sections.map((s) => (
                  <option key={s} value={s}>
                    {s}
                    {inactive.has(s) ? " (hidden)" : ""}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <Chevron />
        </div>
      </div>

      <p role="status" aria-live="polite" className={clsx("col-span-2 lg:col-span-12 text-xs font-medium text-[#8a4b06] -mt-1", !showDirtyNote && "sr-only")}>
        {showDirtyNote ? "You have changes that aren't applied yet. Click Apply filters to update the report." : ""}
      </p>
    </form>
  );
}
