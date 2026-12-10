import "server-only";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import { log } from "@/lib/logger";
import { DEFAULT_SECTIONS, sortSections, type Department, type SectionCatalog, type SectionOption, type YearLevel } from "@/lib/schemas";

export const SECTIONS_TAG = "sections";

type SectionRow = { id: string; code: string; department: Department; year_level: YearLevel; is_active: boolean };
const SECTION_COLUMNS = "id, code, department, year_level, is_active";

const toOption = (r: SectionRow): SectionOption => ({ code: r.code, department: r.department, yearLevel: r.year_level, active: r.is_active });

/** The table is missing until migration 20261210000019 runs (Postgres 42P01; PostgREST PGRST205). */
const isMissingTable = (error: { code?: string } | null) => error?.code === "42P01" || error?.code === "PGRST205";

/**
 * Every section, inactive ones included, in dropdown order. Shared across requests (sections rarely change)
 * and purged immediately by every change under Admin → Sections (SECTIONS_TAG); deduplicated per request too.
 * Forms and their validation narrow this to activeSections; filters and reports use all of it.
 */
export const getSectionCatalog = cache(
  unstable_cache(
    async (): Promise<SectionCatalog> => {
      const { data, error } = await createAdminClient().from("sections").select(SECTION_COLUMNS).returns<SectionRow[]>();
      if (isMissingTable(error)) {
        log.warn("sections_table_missing", { hint: "run migration 20261210000019_sections.sql" });
        return DEFAULT_SECTIONS;
      }
      if (error) throw error;
      return sortSections((data ?? []).map(toOption));
    },
    ["section-catalog"],
    { revalidate: 300, tags: [SECTIONS_TAG] },
  ),
);

export type AdminSectionRow = SectionOption & { id: string; students: number; registrations: number };
export type SectionChange = {
  id: string;
  action: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
  actor: { display_name: string | null } | null;
};

/** Admin → Sections: every section with how many students and registrations use it, plus the latest changes. */
export async function getSectionsAdminData(): Promise<{ sections: AdminSectionRow[]; changes: SectionChange[]; migrated: boolean }> {
  const db = createAdminClient();
  const [rows, usage, changes] = await Promise.all([
    db.from("sections").select(SECTION_COLUMNS).returns<SectionRow[]>(),
    db.rpc("section_usage"),
    db
      .from("attendance_audit_logs")
      .select("id, action, metadata, created_at, actor:profiles(display_name)")
      .in("action", ["section.created", "section.updated", "section.activated", "section.deactivated", "section.deleted"])
      .order("created_at", { ascending: false })
      .limit(8)
      .returns<SectionChange[]>(),
  ]);
  if (isMissingTable(rows.error)) return { sections: [], changes: [], migrated: false };
  if (rows.error) throw rows.error;
  if (usage.error) throw usage.error;
  const counts = new Map(((usage.data ?? []) as { code: string; students: number; registrations: number }[]).map((u) => [u.code, u]));
  const sections = sortSections(
    (rows.data ?? []).map((r) => ({
      ...toOption(r),
      id: r.id,
      students: Number(counts.get(r.code)?.students ?? 0),
      registrations: Number(counts.get(r.code)?.registrations ?? 0),
    })),
  );
  return { sections, changes: changes.data ?? [], migrated: true };
}

export type SectionResult = { ok: true } | { ok: false; code: "DUPLICATE" | "NOT_FOUND" | "IN_USE" | "ERROR" };

async function audit(actorId: string, action: string, metadata: Record<string, unknown>) {
  const { error } = await createAdminClient().from("attendance_audit_logs").insert({ actor_user_id: actorId, action, metadata });
  if (error) log.error("section_audit_failed", { action, message: error.message });
}

export async function createSection(input: { code: string; department: Department; yearLevel: YearLevel }, actorId: string): Promise<SectionResult> {
  const { error } = await createAdminClient()
    .from("sections")
    .insert({ code: input.code, department: input.department, year_level: input.yearLevel });
  if (error?.code === "23505") return { ok: false, code: "DUPLICATE" };
  if (error) {
    log.error("section_create_failed", { message: error.message });
    return { ok: false, code: "ERROR" };
  }
  await audit(actorId, "section.created", { code: input.code, department: input.department, year_level: input.yearLevel });
  return { ok: true };
}

/** Rename and/or move to another year level; students and registrations using it follow (one transaction, audited). */
export async function updateSection(
  id: string,
  input: { code: string; yearLevel: YearLevel },
  actorId: string,
): Promise<{ ok: true; students: number; registrations: number } | Exclude<SectionResult, { ok: true }>> {
  const { data, error } = await createAdminClient().rpc("admin_update_section", {
    p_id: id,
    p_code: input.code,
    p_year_level: input.yearLevel,
    p_actor: actorId,
  });
  if (error) {
    log.error("section_update_failed", { message: error.message });
    return { ok: false, code: "ERROR" };
  }
  const r = data as { ok: boolean; code?: "DUPLICATE" | "NOT_FOUND"; students?: number; registrations?: number };
  return r.ok ? { ok: true, students: Number(r.students ?? 0), registrations: Number(r.registrations ?? 0) } : { ok: false, code: r.code ?? "ERROR" };
}

/** Hide a section from the student forms (or offer it again). Past records keep it either way. */
export async function setSectionActive(id: string, active: boolean, actorId: string): Promise<SectionResult> {
  const { data, error } = await createAdminClient()
    .from("sections")
    .update({ is_active: active })
    .eq("id", id)
    .select(SECTION_COLUMNS)
    .maybeSingle<SectionRow>();
  if (error) {
    log.error("section_toggle_failed", { message: error.message });
    return { ok: false, code: "ERROR" };
  }
  if (!data) return { ok: false, code: "NOT_FOUND" };
  await audit(actorId, active ? "section.activated" : "section.deactivated", { code: data.code, department: data.department, year_level: data.year_level });
  return { ok: true };
}

/** Delete a section nobody uses (IN_USE otherwise: deactivate it instead). Audited in the same transaction. */
export async function deleteSection(id: string, actorId: string): Promise<SectionResult> {
  const { data, error } = await createAdminClient().rpc("admin_delete_section", { p_id: id, p_actor: actorId });
  if (error) {
    log.error("section_delete_failed", { message: error.message });
    return { ok: false, code: "ERROR" };
  }
  const r = data as { ok: boolean; code?: "NOT_FOUND" | "IN_USE" };
  return r.ok ? { ok: true } : { ok: false, code: r.code ?? "ERROR" };
}
