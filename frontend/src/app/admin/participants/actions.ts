"use server";
import { requirePermission, AuthError } from "@/lib/auth/session";
import { sealSearchTerm } from "@/lib/crypto/tokens";
import { isStudentIdSearch } from "@/lib/participant-filters";
import { log } from "@/lib/logger";

export type SealSearchResult = { ok: true; token: string } | { ok: false; error: string };

/**
 * Seals a student-ID search so the participants page can link to it without the ID in the URL.
 * The ID arrives in the POST body (not logged); only the encrypted, expiring token goes back.
 */
export async function sealParticipantSearchAction(q: unknown): Promise<SealSearchResult> {
  try {
    await requirePermission("participants.view");
  } catch (err) {
    if (err instanceof AuthError) return { ok: false, error: err.status === 401 ? "Your session expired. Sign in again." : "You don't have permission to search participants." };
    log.error("participant_search_seal_failed", { error: err instanceof Error ? err.message : "unknown" });
    return { ok: false, error: "Could not search. Please try again." };
  }
  if (typeof q !== "string" || q.length > 80 || !isStudentIdSearch(q)) return { ok: false, error: "Enter a 10-digit student ID." };
  return { ok: true, token: sealSearchTerm(q.trim()) };
}
