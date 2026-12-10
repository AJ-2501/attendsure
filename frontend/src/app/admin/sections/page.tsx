import type { Metadata } from "next";
import { AlertTriangle, History } from "lucide-react";
import { requirePagePermission } from "@/lib/auth/session";
import { getSectionsAdminData, type SectionChange } from "@/lib/services/sections";
import { formatInZone } from "@/lib/time";
import SectionsManager from "./SectionsManager";

export const metadata: Metadata = { title: "Sections" };

const text = (v: unknown) => (typeof v === "string" ? v : "");
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** One line per change, e.g. "Renamed BSN-1H to BSN-1I (updated 3 students, 5 registrations)". */
function describeChange(c: SectionChange): string {
  const m = c.metadata ?? {};
  switch (c.action) {
    case "section.created":
      return `Added ${text(m.code)} · ${text(m.year_level)}`;
    case "section.deleted":
      return `Deleted ${text(m.code)}`;
    case "section.activated":
      return `Showed ${text(m.code)} to students`;
    case "section.deactivated":
      return `Hid ${text(m.code)} from students`;
    case "section.updated": {
      const before = (m.before ?? {}) as Record<string, unknown>;
      const after = (m.after ?? {}) as Record<string, unknown>;
      const parts: string[] = [];
      if (before.code !== after.code) parts.push(`Renamed ${text(before.code)} to ${text(after.code)}`);
      if (before.year_level !== after.year_level) parts.push(`${parts.length ? "moved" : `Moved ${text(after.code)}`} to ${text(after.year_level)}`);
      const students = Number(m.students_updated ?? 0);
      const registrations = Number(m.registrations_updated ?? 0);
      const moved = students + registrations ? ` (updated ${plural(students, "student")}, ${plural(registrations, "registration")})` : "";
      return `${parts.join(", ") || `Saved ${text(after.code)}`}${moved}`;
    }
    default:
      return c.action;
  }
}

export default async function SectionsPage() {
  const [, { sections, changes, migrated }] = await Promise.all([requirePagePermission("sections.manage"), getSectionsAdminData()]);
  const shown = sections.filter((s) => s.active).length;

  return (
    <div className="flex flex-col gap-4 sm:gap-6 animate-fade-up">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-ink">Sections</h1>
        <p className="text-sm text-[#4b6362]">
          {migrated
            ? `${plural(sections.length, "section")} · ${shown.toLocaleString()} shown to students. Students pick from these when they sign up or update their details.`
            : "Sections can't be managed yet."}
        </p>
      </div>

      {!migrated ? (
        <div role="alert" className="card p-5 flex items-start gap-3 text-sm text-[#5c3a06] bg-warning-50 border-warning-500/40">
          <AlertTriangle className="w-5 h-5 shrink-0 text-warning-600" aria-hidden="true" />
          <p>
            Run the latest database update first: <span className="font-mono">backend/supabase/APPLY_ATTENDSURE_UPDATES.sql</span> (or migration{" "}
            <span className="font-mono">20261210000019_sections.sql</span>) in the Supabase SQL Editor. Until then, students see the standard section list.
          </p>
        </div>
      ) : (
        <SectionsManager sections={sections} />
      )}

      {changes.length > 0 && (
        <section className="card p-4 sm:p-5" aria-labelledby="section-changes">
          <h2 id="section-changes" className="font-bold text-ink flex items-center gap-2">
            <History className="w-4 h-4 text-brand-600" aria-hidden="true" /> Recent changes
          </h2>
          <ul className="mt-3 divide-y divide-[#eef4f3]">
            {changes.map((c) => (
              <li key={c.id} className="py-2.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-3 min-w-0">
                <span className="text-sm text-ink break-words min-w-0">{describeChange(c)}</span>
                <span className="text-xs text-[#4b6362] shrink-0">
                  {c.actor?.display_name ? `${c.actor.display_name} · ` : ""}
                  {formatInZone(c.created_at, "Asia/Manila", { dateStyle: "medium", timeStyle: "short" })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
