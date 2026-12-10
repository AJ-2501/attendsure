"use client";
import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { clsx } from "clsx";
import { ChevronDown, Filter, Loader2, Search, X } from "lucide-react";
import { DEPARTMENTS, YEAR_LEVELS, type Department, type SectionCatalog, type YearLevel } from "@/lib/schemas";
import {
  hasActiveFilters,
  isStudentIdSearch,
  NO_PARTICIPANT_FILTERS,
  PARTICIPANT_STATUSES,
  participantsQuery,
  sameFilters,
  sectionAfterDepartmentChange,
  sectionAfterYearLevelChange,
  sectionGroupsFor,
  STATUS_LABEL,
  type ParticipantFilterValues,
} from "@/lib/participant-filters";
import { sealParticipantSearchAction } from "./actions";

interface Props {
  /** Every section, inactive ones included (past registrations may use them). */
  sections: SectionCatalog;
  events: { id: string; name: string }[];
  activeEventId: string;
  q: string;
  department: Department | "";
  yearLevel: YearLevel | "";
  section: string;
  status: string;
  /** The URL held a sealed student-ID search that has expired or was altered. */
  searchExpired?: boolean;
}

const Chevron = () => (
  <ChevronDown className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />
);

/**
 * Participant filters. Changes are staged here and only take effect on "Apply filters" (or Enter),
 * so an admin can set several filters at once; "Clear" resets and applies straight away.
 */
export default function ParticipantFilters({ sections, events, activeEventId, q, department, yearLevel, section, status, searchExpired = false }: Props) {
  const inactive = new Set(sections.filter((s) => !s.active).map((s) => s.code));
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  const [selectedEvent, setSelectedEvent] = useState(activeEventId);
  const [searchQuery, setSearchQuery] = useState(q);
  const [departmentFilter, setDepartmentFilter] = useState<Department | "">(department);
  const [yearLevelFilter, setYearLevelFilter] = useState<YearLevel | "">(yearLevel);
  const [sectionFilter, setSectionFilter] = useState(section);
  const [statusFilter, setStatusFilter] = useState(status);
  const [searchError, setSearchError] = useState("");

  const applied: ParticipantFilterValues = { q, department, yearLevel, section, status };
  const staged: ParticipantFilterValues = {
    q: searchQuery.trim(),
    department: departmentFilter,
    yearLevel: yearLevelFilter,
    section: sectionFilter,
    status: statusFilter,
  };
  const dirty = selectedEvent !== activeEventId || !sameFilters(staged, applied);
  const showDirtyNote = dirty && !pending;
  const canClear = hasActiveFilters(applied) || hasActiveFilters(staged);

  function go(eventId: string, f: ParticipantFilterValues) {
    setSearchError("");
    // Every new filter set starts at page 1.
    startTransition(async () => {
      // A student ID is sent to the server in a POST body and comes back sealed, so the ID itself
      // never reaches the address bar, browser history or request logs.
      let sealed: string | undefined;
      if (isStudentIdSearch(f.q)) {
        const res = await sealParticipantSearchAction(f.q);
        if (!res.ok) {
          setSearchError(res.error);
          return;
        }
        sealed = res.token;
      }
      router.push(`${pathname}?${participantsQuery(eventId, f, 1, sealed)}`);
    });
  }

  function clearAll() {
    setSearchQuery("");
    setDepartmentFilter("");
    setYearLevelFilter("");
    setSectionFilter("");
    setStatusFilter("");
    go(selectedEvent, NO_PARTICIPANT_FILTERS);
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go(selectedEvent, staged);
      }}
      aria-busy={pending}
      className="card p-3 sm:p-4 grid grid-cols-2 lg:grid-cols-12 gap-3 items-end"
    >
      <div className="col-span-2 lg:col-span-4 min-w-0">
        <label htmlFor="f-event" className="label">Event</label>
        <div className="relative">
          <select id="f-event" name="event" value={selectedEvent} onChange={(e) => setSelectedEvent(e.target.value)} className="input appearance-none pr-9">
            {events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <Chevron />
        </div>
      </div>
      <div className="col-span-2 lg:col-span-5 min-w-0">
        <label htmlFor="f-q" className="label">Search</label>
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#4b6362] pointer-events-none" aria-hidden="true" />
          <input
            id="f-q"
            type="search"
            name="q"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Reference code or Student ID"
            className="input pl-9"
            enterKeyHint="search"
            aria-invalid={searchError ? true : undefined}
            aria-describedby={searchError || searchExpired ? "f-q-note" : undefined}
          />
        </div>
        {(searchError || searchExpired) && (
          <p id="f-q-note" role="alert" className="mt-1 text-xs font-semibold text-danger-600">
            {searchError || "That student ID search has expired. Search again."}
          </p>
        )}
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

      <div className="col-span-2 lg:col-span-3 min-w-0">
        <label htmlFor="f-department" className="label">College / department</label>
        <div className="relative">
          <select
            id="f-department"
            name="department"
            value={departmentFilter}
            onChange={(e) => {
              const next = e.target.value as Department | "";
              setDepartmentFilter(next);
              // A section from the other college no longer fits: clear it.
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
      <div className="min-w-0 lg:col-span-3">
        <label htmlFor="f-year" className="label">Year level</label>
        <div className="relative">
          <select
            id="f-year"
            name="yearLevel"
            value={yearLevelFilter}
            onChange={(e) => {
              const next = e.target.value as YearLevel | "";
              setYearLevelFilter(next);
              // A section from another year no longer fits: clear it.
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
      <div className="min-w-0 lg:col-span-3">
        <label htmlFor="f-section" className="label">Section</label>
        <div className="relative">
          <select id="f-section" name="section" value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)} className="input appearance-none pr-9">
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
      <div className="col-span-2 lg:col-span-3 min-w-0">
        <label htmlFor="f-status" className="label">Status</label>
        <div className="relative">
          <select id="f-status" name="status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="input appearance-none pr-9">
            <option value="">All Status</option>
            {PARTICIPANT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <Chevron />
        </div>
      </div>

      <p role="status" aria-live="polite" className={clsx("col-span-2 lg:col-span-12 text-xs font-medium text-[#8a4b06] -mt-1", !showDirtyNote && "sr-only")}>
        {showDirtyNote ? "You have changes that aren't applied yet. Click Apply filters to update the list." : ""}
      </p>
    </form>
  );
}
