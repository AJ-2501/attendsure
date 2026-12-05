import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { makeFakeDb } from "./helpers/fake-db";

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";

type Profile = { id: string; role: string; student_id_digest: string | null; full_name_encrypted: string | null; student_id_encrypted: string | null };
const COMPLETE: Profile = { id: "p1", role: "student", student_id_digest: "d", full_name_encrypted: "n", student_id_encrypted: "s" };
const NEW: Profile = { id: "p1", role: "student", student_id_digest: null, full_name_encrypted: null, student_id_encrypted: null };

let profile: Profile | null = null;
let user: Record<string, unknown>;
const signOut = vi.fn(async () => ({}));
const exchangeCodeForSession = vi.fn(async () => ({ data: { user }, error: null }));
const fake = makeFakeDb(() => ({ data: profile }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession, signOut } }),
  createAdminClient: () => fake.db,
}));

const { GET } = await import("@/app/auth/callback/route");

function googleUser(patch: Record<string, unknown> = {}) {
  return {
    id: "u1",
    email: "jdcruz.student@ua.edu.ph",
    created_at: new Date().toISOString(),
    email_confirmed_at: new Date().toISOString(),
    identities: [{ provider: "google" }],
    user_metadata: { email_verified: true, full_name: "Juan Dela Cruz" },
    ...patch,
  };
}

async function callback(qs: string) {
  const res = await GET(new NextRequest(`http://localhost/auth/callback?${qs}`));
  const loc = new URL(res.headers.get("location")!);
  return `${loc.pathname}${loc.search}`;
}

describe("GET /auth/callback (unified Google sign-in + registration)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    user = googleUser();
  });

  it("sends a registered student straight to /me", async () => {
    profile = COMPLETE;
    expect(await callback("code=c")).toBe("/me");
    expect(signOut).not.toHaveBeenCalled();
  });

  it("keeps the event a registered student came to register for", async () => {
    profile = COMPLETE;
    expect(await callback(`code=c&next=${encodeURIComponent(`/me?register=${EVENT}`)}`)).toBe(`/me?register=${EVENT}`);
  });

  it("keeps a new student signed in and routes them to onboarding", async () => {
    profile = NEW;
    expect(await callback("code=c")).toBe("/student/onboarding");
    expect(signOut).not.toHaveBeenCalled();
    expect(fake.db.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("carries the pending event into onboarding", async () => {
    profile = NEW;
    expect(await callback(`code=c&next=${encodeURIComponent(`/me?register=${EVENT}`)}`)).toBe(`/student/onboarding?event=${EVENT}`);
  });

  it("treats a legacy account with only a claimed student ID as incomplete", async () => {
    profile = { ...NEW, student_id_digest: "d" };
    expect(await callback("code=c")).toBe("/student/onboarding");
  });

  it("rejects a non-UA Google account and removes the account it just created", async () => {
    profile = NEW;
    user = googleUser({ email: "someone@gmail.com" });
    expect(await callback("code=c")).toBe("/student/login?error=domain");
    expect(signOut).toHaveBeenCalled();
    expect(fake.db.auth.admin.deleteUser).toHaveBeenCalledWith("u1");
  });

  it("rejects an email Google hasn't verified and cleans up", async () => {
    profile = NEW;
    user = googleUser({ user_metadata: { email_verified: false }, email_confirmed_at: null });
    expect(await callback("code=c")).toBe("/student/login?error=unverified");
    expect(signOut).toHaveBeenCalled();
    expect(fake.db.auth.admin.deleteUser).toHaveBeenCalledWith("u1");
  });

  it("never deletes an existing registered account on rejection", async () => {
    profile = COMPLETE;
    user = googleUser({ email: "someone@gmail.com" });
    expect(await callback("code=c")).toBe("/student/login?error=domain");
    expect(fake.db.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("keeps staff out without deleting them", async () => {
    profile = { ...COMPLETE, role: "event_admin" };
    expect(await callback("code=c")).toBe("/student/login?error=not_student");
    expect(signOut).toHaveBeenCalled();
    expect(fake.db.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("reports a cancelled Google consent screen", async () => {
    expect(await callback("error=access_denied")).toBe("/student/login?error=cancelled");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("ignores an off-site next target", async () => {
    profile = COMPLETE;
    expect(await callback(`code=c&next=${encodeURIComponent("//evil.example")}`)).toBe("/me");
  });
});
