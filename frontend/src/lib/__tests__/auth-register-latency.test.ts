import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { FIELD, tdesEncrypt } from "@/lib/crypto/tdes";
import { signVerifiedUser, VERIFIED_USER_HEADER } from "@/lib/auth/verified-user";

/**
 * Latency profile of the post-sign-in paths: every Supabase call (query, RPC, auth) takes RTT ms, so the
 * wall time is RTT × the number of calls that wait on each other. On Vercel, RTT is the round trip from
 * the function's region to the Supabase project.
 */
const RTT = 100;
const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let calls: string[] = [];
/** Critical-path depth: a call waits on everything that finished before it started. */
let finishedLevel = 0;
let depth = 0;
async function roundTrip(label: string) {
  calls.push(label);
  const level = finishedLevel + 1;
  depth = Math.max(depth, level);
  await sleep(RTT);
  finishedLevel = Math.max(finishedLevel, level);
}
let profileRow: Record<string, unknown>;
const complete = () => ({
  id: "p1",
  role: "student",
  display_name: null,
  full_name_encrypted: tdesEncrypt("Juan Dela Cruz", FIELD.profileName),
  student_id_encrypted: tdesEncrypt("2021001955", FIELD.profileStudentId),
  student_id_digest: "d",
  section: "BSN-1A",
  year_level: "1st Year",
  department: "College of Nursing",
});
const hour = 3600_000;
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
const event = {
  id: EVENT, slug: "e", name: "Nursing Week", description: "", venue: "Gym", organizer: "", timezone: "Asia/Manila",
  starts_at: iso(48 * hour), ends_at: iso(50 * hour), registration_opens_at: iso(-hour), registration_closes_at: iso(24 * hour),
  time_in_opens_at: iso(47 * hour), time_in_closes_at: iso(49 * hour), time_out_opens_at: null, time_out_closes_at: null,
  time_in_qr_ttl_seconds: 900, time_out_qr_ttl_seconds: 900, capacity: 100, allow_time_in: true, allow_time_out: false,
  require_time_out: false, student_id_pattern: "^[0-9]{10}$", student_id_hint: "", required_fields: { department: false, year_level: false, email: false },
  status: "published", created_by: null, created_at: iso(-hour), updated_at: iso(-hour),
};

function respond(table: string, op: string, columns: string | undefined) {
  if (table === "profiles" && op === "select") return columns === "id" ? { data: [] } : { data: profileRow };
  if (table === "profiles" && op === "update") {
    profileRow = complete();
    return { data: null };
  }
  if (table === "events") return { data: event };
  return { data: null };
}

/** Supabase client stand-in: every awaited query or RPC is one round trip. */
const db = {
  from(table: string) {
    let op = "select";
    let columns: string | undefined;
    const run = async () => {
      await roundTrip(`${op} ${table}`);
      return { error: null, count: null, ...respond(table, op, columns) };
    };
    const b: Record<string, unknown> = {};
    for (const m of ["eq", "neq", "is", "gt", "gte", "order", "limit", "range", "returns"]) b[m] = () => b;
    b.select = (c?: string) => ((columns ??= c), b);
    b.update = () => ((op = "update"), b);
    b.insert = () => ((op = "insert"), b);
    b.maybeSingle = run;
    b.single = run;
    b.then = (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => run().then(ok, err);
    return b;
  },
  async rpc(name: string) {
    await roundTrip(`rpc ${name}`);
    if (name === "rate_limit_hit") return { data: true, error: null };
    if (name === "register_participant") return { data: { ok: true, code: "REGISTERED", registration_id: "r1" }, error: null };
    return { data: null, error: null };
  },
  auth: { admin: { deleteUser: async () => ({}) } },
};

const auth = {
  async exchangeCodeForSession() {
    await roundTrip("auth exchange");
    return {
      data: { user: { id: "u1", email: "jdcruz.student@ua.edu.ph", created_at: iso(-hour), email_confirmed_at: iso(-hour), identities: [{ provider: "google" }], user_metadata: { email_verified: true } } },
      error: null,
    };
  },
  async getClaims() {
    await roundTrip("auth claims");
    return { data: { claims: { sub: "u1", user_metadata: { full_name: "Juan Dela Cruz" } } }, error: null };
  },
  signOut: async () => ({}),
};

vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => db, createClient: async () => ({ auth }) }));
vi.mock("next/headers", () => ({
  // The proxy already verified the session and forwarded the user (no Auth call in the render).
  headers: async () => new Headers({ [VERIFIED_USER_HEADER]: signVerifiedUser({ id: "u1", email: "jdcruz.student@ua.edu.ph" })! }),
  cookies: async () => ({ getAll: () => [], set: () => undefined }),
}));
class Redirect extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));

const { quickRegisterAction } = await import("@/app/me/actions");
const { completeOnboardingAction } = await import("@/app/(auth)/student/onboarding/actions");
const { GET: callback } = await import("@/app/auth/callback/route");

async function timed(fn: () => Promise<unknown>) {
  calls = [];
  finishedLevel = 0;
  depth = 0;
  const t0 = performance.now();
  let out: unknown;
  try {
    out = await fn();
  } catch (e) {
    if (!(e instanceof Redirect)) throw e;
    out = e.message;
  }
  const ms = Math.round(performance.now() - t0);
  return { ms, roundTrips: depth, calls: calls.length, out };
}

const report = (label: string, r: { ms: number; roundTrips: number; calls: number }) =>
  process.stdout.write(`[latency] ${label}: ${r.ms} ms at ${RTT} ms/call = ${r.roundTrips} sequential round trips (${r.calls} calls: ${calls.join(", ")})\n`);

describe("post-sign-in latency", () => {
  beforeEach(() => {
    profileRow = complete();
  });

  it("one-tap register (/me quickRegisterAction)", async () => {
    const fd = new FormData();
    fd.set("eventId", EVENT);
    const r = await timed(() => quickRegisterAction(fd));
    report("one-tap register", r);
    expect(r.out).toMatch(/^\/me\?registered=SA-/);
    // Session -> [rate limit, event] -> register RPC -> link (was 6: profile read twice, event after the rate limit).
    expect(r.roundTrips).toBeLessThanOrEqual(4);
    expect(calls.filter((c) => c === "select profiles")).toHaveLength(1);
  });

  it("onboarding + register (first sign-in)", async () => {
    profileRow = { ...complete(), full_name_encrypted: null, student_id_encrypted: null, student_id_digest: null, section: null, year_level: null, department: null };
    const r = await timed(() =>
      completeOnboardingAction({ eventId: EVENT, studentId: "2021001955", department: "College of Nursing", section: "BSN-1A", consent: true }),
    );
    report("onboarding + register", r);
    // Session -> [rate limit, Google name, event] -> ID check -> save -> [register RPC, audit] -> link (was 9).
    expect(r.roundTrips).toBeLessThanOrEqual(6);
    expect(r.out).toMatchObject({ ok: true, redirectTo: expect.stringMatching(/^\/me\?registered=SA-/) });
  });

  it("Google callback (registered student)", async () => {
    const r = await timed(async () => (await callback(new NextRequest("http://localhost/auth/callback?code=c"))).headers.get("location"));
    report("callback", r);
    // Code exchange, then the profile it identifies: the two depend on each other.
    expect(r.roundTrips).toBe(2);
    expect(r.out).toBe("http://localhost/me");
  });
});
