import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const signOut = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signOut } }) }));

const { POST } = await import("@/app/api/auth/signout/route");

function request(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/auth/signout", { method: "POST", headers });
}

describe("POST /api/auth/signout", () => {
  beforeEach(() => vi.clearAllMocks());

  it("revokes the session and expires every sb-* cookie (including chunks)", async () => {
    const res = await POST(
      request({ origin: "http://localhost", cookie: "sb-abc-auth-token.0=x; sb-abc-auth-token.1=y; theme=dark" }),
    );
    expect(res.status).toBe(200);
    expect(signOut).toHaveBeenCalledOnce();
    const cleared = res.headers.getSetCookie().filter((c) => c.startsWith("sb-"));
    expect(cleared).toHaveLength(2);
    expect(cleared.every((c) => /^sb-abc-auth-token\.[01]=;/.test(c) && /Max-Age=0/i.test(c))).toBe(true);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("still clears cookies when the session was already revoked", async () => {
    signOut.mockRejectedValueOnce(new Error("session not found"));
    const res = await POST(request({ cookie: "sb-abc-auth-token=x" }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().filter((c) => c.startsWith("sb-"))).toHaveLength(1);
  });

  it("ends the PDF export verification, so the verified email isn't kept for the next sign-in", async () => {
    const res = await POST(request({ origin: "http://localhost", cookie: "sb-abc-auth-token=x; as_export_verifier=signed" }));
    const cleared = res.headers.getSetCookie();
    expect(cleared.find((c) => c.startsWith("as_export_verifier="))).toMatch(/^as_export_verifier=;.*Path=\/api;.*Max-Age=0/i);
    expect(cleared.find((c) => c.startsWith("as_export_oauth="))).toMatch(/^as_export_oauth=;.*Path=\/api\/auth\/export-verify;.*Max-Age=0/i);
  });

  it("keeps the export verification when a cross-origin sign-out is refused", async () => {
    const res = await POST(request({ origin: "https://evil.example", cookie: "as_export_verifier=signed" }));
    expect(res.headers.getSetCookie()).toHaveLength(0);
  });

  it("rejects cross-origin sign-out", async () => {
    const res = await POST(request({ origin: "https://evil.example", cookie: "sb-abc-auth-token=x" }));
    expect(res.status).toBe(403);
    expect(signOut).not.toHaveBeenCalled();
  });
});
