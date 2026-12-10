"use server";
import { revalidatePath, revalidateTag } from "next/cache";
import { requirePermission, AuthError } from "@/lib/auth/session";
import { DEPARTMENT_SHORT, sectionInputSchema } from "@/lib/schemas";
import { createSection, deleteSection, setSectionActive, updateSection, SECTIONS_TAG, type SectionResult } from "@/lib/services/sections";
import { log } from "@/lib/logger";

export type SectionActionResult =
  | { ok: true; message: string }
  | { ok: false; error: string; fields?: Partial<Record<"department" | "yearLevel" | "code", string>> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const editSchema = sectionInputSchema.omit({ department: true });

function failure(err: unknown): SectionActionResult {
  if (err instanceof AuthError) return { ok: false, error: err.status === 401 ? "Your session expired. Sign in again." : "You don't have permission to manage sections." };
  log.error("section_action_failed", { error: err instanceof Error ? err.message : "unknown" });
  return { ok: false, error: "Could not save the change. Please try again." };
}

function fieldErrors(error: { flatten: () => { fieldErrors: Record<string, string[] | undefined> } }) {
  const f = error.flatten().fieldErrors;
  return { department: f.department?.[0], yearLevel: f.yearLevel?.[0], code: f.code?.[0] };
}

const ERROR_MESSAGE: Record<Exclude<SectionResult, { ok: true }>["code"], string> = {
  DUPLICATE: "A section with this name already exists.",
  NOT_FOUND: "This section no longer exists. Refresh the page.",
  IN_USE: "Students or registrations use this section, so it can't be deleted. Hide it instead.",
  ERROR: "Could not save the change. Please try again.",
};

/** Every form and filter reads the shared section list: purge it so the change shows everywhere at once. */
function refresh() {
  revalidateTag(SECTIONS_TAG, { expire: 0 });
  revalidatePath("/admin/sections");
}

export async function addSectionAction(data: unknown): Promise<SectionActionResult> {
  try {
    const staff = await requirePermission("sections.manage");
    const parsed = sectionInputSchema.safeParse(data);
    if (!parsed.success) return { ok: false, error: "Please fix the highlighted fields.", fields: fieldErrors(parsed.error) };
    const r = await createSection(parsed.data, staff.profileId);
    if (!r.ok) return { ok: false, error: ERROR_MESSAGE[r.code], fields: r.code === "DUPLICATE" ? { code: ERROR_MESSAGE.DUPLICATE } : undefined };
    refresh();
    return { ok: true, message: `${parsed.data.code} was added to ${DEPARTMENT_SHORT[parsed.data.department]} · ${parsed.data.yearLevel}. Students can pick it now.` };
  } catch (err) {
    return failure(err);
  }
}

export async function updateSectionAction(id: string, data: unknown): Promise<SectionActionResult> {
  try {
    const staff = await requirePermission("sections.manage");
    if (!UUID.test(id)) return { ok: false, error: ERROR_MESSAGE.NOT_FOUND };
    const parsed = editSchema.safeParse(data);
    if (!parsed.success) return { ok: false, error: "Please fix the highlighted fields.", fields: fieldErrors(parsed.error) };
    const r = await updateSection(id, parsed.data, staff.profileId);
    if (!r.ok) return { ok: false, error: ERROR_MESSAGE[r.code], fields: r.code === "DUPLICATE" ? { code: ERROR_MESSAGE.DUPLICATE } : undefined };
    refresh();
    const moved = r.students + r.registrations;
    return {
      ok: true,
      message: moved
        ? `Saved ${parsed.data.code}. Updated ${r.students.toLocaleString()} student${r.students === 1 ? "" : "s"} and ${r.registrations.toLocaleString()} registration${r.registrations === 1 ? "" : "s"} to match.`
        : `Saved ${parsed.data.code}.`,
    };
  } catch (err) {
    return failure(err);
  }
}

export async function setSectionActiveAction(id: string, code: string, active: boolean): Promise<SectionActionResult> {
  try {
    const staff = await requirePermission("sections.manage");
    if (!UUID.test(id)) return { ok: false, error: ERROR_MESSAGE.NOT_FOUND };
    const r = await setSectionActive(id, Boolean(active), staff.profileId);
    if (!r.ok) return { ok: false, error: ERROR_MESSAGE[r.code] };
    refresh();
    return { ok: true, message: active ? `${code} is shown to students again.` : `${code} is hidden from students. Past records keep it.` };
  } catch (err) {
    return failure(err);
  }
}

export async function deleteSectionAction(id: string, code: string): Promise<SectionActionResult> {
  try {
    const staff = await requirePermission("sections.manage");
    if (!UUID.test(id)) return { ok: false, error: ERROR_MESSAGE.NOT_FOUND };
    const r = await deleteSection(id, staff.profileId);
    if (!r.ok) return { ok: false, error: ERROR_MESSAGE[r.code] };
    refresh();
    return { ok: true, message: `Deleted ${code}.` };
  } catch (err) {
    return failure(err);
  }
}
