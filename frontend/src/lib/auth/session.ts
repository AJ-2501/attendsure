import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { can, isStaffRole, type Permission, type Role } from "./permissions";
import { readVerifiedUser, VERIFIED_USER_HEADER, type VerifiedUser } from "./verified-user";

export interface SessionProfile {
  profileId: string;
  authUserId: string;
  email: string | null;
  /** Staff only: student profiles keep no plaintext name (see getAuthDisplayName). */
  displayName: string | null;
  role: Role;
  /** Student registration finished: name, student ID and its lookup digest are all saved. */
  profileComplete: boolean;
}

export type SessionProfileRow = {
  id: string;
  role: Role;
  display_name: string | null;
  full_name_encrypted: string | null;
  student_id_encrypted: string | null;
  student_id_digest: string | null;
  section: string | null;
  year_level: string | null;
  department: string | null;
};

/** The one rule for "this student finished registration" (onboarding + Data Privacy consent). */
export function isProfileComplete(p: Pick<SessionProfileRow, "full_name_encrypted" | "student_id_encrypted" | "student_id_digest">): boolean {
  return Boolean(p.full_name_encrypted && p.student_id_encrypted && p.student_id_digest);
}

/** Where an incomplete student finishes registration, keeping the event they came for. */
export function onboardingPath(eventId?: string | null): string {
  return eventId && /^[0-9a-f-]{36}$/i.test(eventId) ? `/student/onboarding?event=${eventId}` : "/student/onboarding";
}

/** The user the proxy verified for this request, else verify the session's JWT here (getClaims). */
async function getVerifiedUser(): Promise<VerifiedUser | null> {
  const forwarded = readVerifiedUser((await headers()).get(VERIFIED_USER_HEADER));
  if (forwarded) return forwarded;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims?.sub) return null;
  return { id: claims.sub, email: typeof claims.email === "string" ? claims.email : null };
}

/**
 * The full profile row behind each session object. The session check reads the whole row once, so the
 * student's saved details (one-tap registration, onboarding, /me) come from it instead of a second
 * profiles query. Kept off the object itself: it holds the encrypted fields and must never be serialized.
 */
const sessionRows = new WeakMap<SessionProfile, SessionProfileRow>();

/** The profile row read with this session (null for a session object from elsewhere, e.g. a test). */
export function sessionProfileRow(session: SessionProfile): SessionProfileRow | null {
  return sessionRows.get(session) ?? null;
}

/**
 * Resolve the current user from the verified Supabase session (getClaims() verifies the
 * JWT signature, in the proxy or here) and load the role from the database — never from the client.
 */
export const getSessionProfile = cache(async (): Promise<SessionProfile | null> => {
  const user = await getVerifiedUser();
  if (!user) return null;
  const { data: profile } = await createAdminClient()
    .from("profiles")
    .select("id, role, display_name, full_name_encrypted, student_id_encrypted, student_id_digest, section, year_level, department")
    .eq("auth_user_id", user.id)
    .maybeSingle<SessionProfileRow>();
  if (!profile) return null;
  const session: SessionProfile = {
    profileId: profile.id,
    authUserId: user.id,
    email: user.email,
    displayName: profile.display_name,
    role: profile.role,
    profileComplete: isProfileComplete(profile),
  };
  sessionRows.set(session, profile);
  return session;
});

/**
 * The signed-in user's name from their own auth metadata (Google sends full_name / name).
 * Student names are never copied into profiles.display_name in plaintext: read them here only when
 * needed (onboarding), then store them encrypted. Read from the verified access token (getClaims).
 */
export const getAuthDisplayName = cache(async (): Promise<string | null> => {
  const { data, error } = await (await createClient()).auth.getClaims();
  if (error || !data?.claims) return null;
  const meta = (data.claims.user_metadata ?? {}) as Record<string, unknown>;
  const name = [meta.display_name, meta.full_name, meta.name].find((v): v is string => typeof v === "string" && v.trim() !== "");
  return name ?? null;
});

export class AuthError extends Error {
  constructor(public status: 401 | 403) {
    super(status === 401 ? "Authentication required" : "You do not have permission to perform this action");
  }
}

/** For route handlers / server actions: throws AuthError. */
export async function requirePermission(permission: Permission): Promise<SessionProfile> {
  const p = await getSessionProfile();
  if (!p) throw new AuthError(401);
  if (!can(p.role, permission)) throw new AuthError(403);
  return p;
}

/** For server-component pages: redirects. */
export async function requirePagePermission(permission: Permission): Promise<SessionProfile> {
  const p = await getSessionProfile();
  if (!p) redirect("/login");
  if (!isStaffRole(p.role)) redirect("/me");
  if (!can(p.role, permission)) redirect("/admin?error=forbidden");
  return p;
}

/** Signed-in students only (registration may be unfinished); staff are sent to the admin dashboard. */
export async function requireSignedInStudent(): Promise<SessionProfile> {
  const p = await getSessionProfile();
  if (!p) redirect("/student/login");
  if (isStaffRole(p.role)) redirect("/admin");
  return p;
}

/**
 * For student pages and actions: signed-in students who finished registration. Anyone else with an
 * unfinished profile is sent to onboarding first (keeping `eventId`), so no pass, registration or
 * claim can happen without a bound student ID and Data Privacy consent.
 */
export async function requireStudentPage(eventId?: string | null): Promise<SessionProfile> {
  const p = await requireSignedInStudent();
  if (!p.profileComplete) redirect(onboardingPath(eventId));
  return p;
}
