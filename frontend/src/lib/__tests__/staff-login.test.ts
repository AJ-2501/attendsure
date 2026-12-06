import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { INVALID_CREDENTIALS_MESSAGE, STAFF_LOGIN_RATE_LIMITED_MESSAGE } from "@/lib/auth/staff-username";

// The real checkRateLimit + RATE_LIMITS run against this stand-in for the rate_limit_hit RPC: a fixed
// window counter per key, so the configured limits (5 per username, 10 per IP) are what's tested.
let counters = new Map<string, number>();
let limiterDown = false;
const rpc = vi.fn(async (_name: string, args: { p_key: string; p_max: number }) => {
  if (limiterDown) return { data: null, error: { message: "connection refused" } };
  const n = (counters.get(args.p_key) ?? 0) + 1;
  counters.set(args.p_key, n);
  return { data: n <= args.p_max, error: null };
});

// Accounts: username -> password and role.
const ACCOUNTS: Record<string, { id: string; password: string; role: string }> = {
  "admin@staff.attendsure.invalid": { id: "u-admin", password: "correct-horse", role: "event_admin" },
  "scanner@staff.attendsure.invalid": { id: "u-scan", password: "scan-pass", role: "scanner_staff" },
  "student@staff.attendsure.invalid": { id: "u-stud", password: "stud-pass", role: "student" },
};
const ROLES = Object.fromEntries(Object.values(ACCOUNTS).map((a) => [a.id, a.role]));

const signInWithPassword = vi.fn(async ({ email, password }: { email: string; password: string }) => {
  const acct = ACCOUNTS[email];
  return acct && acct.password === password
    ? { data: { user: { id: acct.id } }, error: null }
    : { data: { user: null }, error: { message: "Invalid login credentials" } };
});
const signOut = vi.fn(async () => ({ error: null }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithPassword, signOut } }),
  createAdminClient: () => ({
    rpc,
    from: () => {
      let userId = "";
      const b = {
        select: () => b,
        eq: (_col: string, v: string) => ((userId = v), b),
        maybeSingle: async () => ({ data: ROLES[userId] ? { role: ROLES[userId] } : null, error: null }),
      };
      return b;
    },
  }),
}));

const { POST } = await import("@/app/api/auth/staff-login/route");

function login(username: string, password: string, ip = "203.0.113.7", headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("http://localhost/api/auth/staff-login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": ip, origin: "http://localhost", ...headers },
      body: JSON.stringify({ username, password }),
    }),
  );
}
const body = async (res: Response) => (await res.json()) as { ok: boolean; data?: unknown; error?: { code: string; message: string } };

beforeEach(() => {
  counters = new Map();
  limiterDown = false;
  vi.clearAllMocks();
});

describe("POST /api/auth/staff-login", () => {
  it("signs in a staff member and keeps the session", async () => {
    const res = await login("admin", "correct-horse");
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ ok: true, data: { ok: true } });
    expect(signInWithPassword).toHaveBeenCalledWith({ email: "admin@staff.attendsure.invalid", password: "correct-horse" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("locks the username on the 6th attempt in 15 minutes, even with the right password", async () => {
    for (let i = 0; i < 5; i++) expect((await login("admin", `wrong-${i}`)).status).toBe(401);
    const res = await login("admin", "correct-horse");
    expect(res.status).toBe(429);
    expect(await body(res)).toMatchObject({ ok: false, error: { code: "RATE_LIMITED", message: STAFF_LOGIN_RATE_LIMITED_MESSAGE } });
    // Blocked before Supabase Auth: only the 5 earlier attempts reached it.
    expect(signInWithPassword).toHaveBeenCalledTimes(5);
  });

  it("counts every spelling of a username against the same lockout", async () => {
    for (const u of ["admin", "Admin", " ADMIN ", "admin", "aDmIn"]) await login(u, "wrong");
    expect((await login("admin", "correct-horse")).status).toBe(429);
  });

  it("limits one IP to 10 attempts across usernames, without blocking other IPs", async () => {
    const names = ["admin", "scanner", "ghost1", "ghost2", "ghost3", "ghost4", "ghost5", "ghost6", "ghost7", "ghost8"];
    for (const u of names) expect((await login(u, "wrong")).status).toBe(401);
    // 11th attempt from that IP: blocked, even for an account with no failures of its own.
    const blocked = await login("scanner", "scan-pass");
    expect(blocked.status).toBe(429);
    expect((await body(blocked)).error?.message).toBe(STAFF_LOGIN_RATE_LIMITED_MESSAGE);
    // Another IP is unaffected.
    expect((await login("scanner", "scan-pass", "198.51.100.20")).status).toBe(200);
  });

  it("rejects a non-staff account with the same message as a wrong password, and signs it out", async () => {
    const student = await login("student", "stud-pass");
    const wrong = await login("admin", "nope");
    expect(student.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await body(student)).toEqual(await body(wrong));
    expect((await body(await login("student", "stud-pass"))).error).toEqual({ code: "INVALID_CREDENTIALS", message: INVALID_CREDENTIALS_MESSAGE });
    expect(signOut).toHaveBeenCalled();
  });

  it("gives an unknown username the same 401 as a wrong password", async () => {
    const unknown = await login("nobody", "whatever");
    expect(unknown.status).toBe(401);
    expect(await body(unknown)).toEqual(await body(await login("admin", "nope")));
  });

  it("fails closed: no sign-in at all when the rate limiter is unavailable", async () => {
    limiterDown = true;
    const res = await login("admin", "correct-horse");
    expect(res.status).toBe(429);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("logs a lockout with the IP only, never the password", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (let i = 0; i < 6; i++) await login("admin", "s3cret-guess");
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("staff_login_rate_limited");
    expect(logged).toContain("203.0.113.7");
    expect(logged).not.toContain("s3cret-guess");
    warn.mockRestore();
  });

  it("rejects malformed input before counting or signing in", async () => {
    const res = await login("", "");
    expect(res.status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("refuses a sign-in started from another site", async () => {
    const res = await login("admin", "correct-horse", "203.0.113.7", { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });
});
