import { beforeEach, describe, expect, it, vi } from "vitest";
import { participantsQuery } from "@/lib/participant-filters";
import { openSearchTerm, sealSearchTerm } from "@/lib/crypto/tokens";

class Forbidden extends Error {
  status = 403 as const;
}
const requirePermission = vi.fn();
vi.mock("@/lib/auth/session", () => ({ requirePermission, AuthError: Forbidden }));

const { sealParticipantSearchAction } = await import("@/app/admin/participants/actions");

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";
const NONE = { q: "", department: "", yearLevel: "", section: "", status: "" } as const;
const ID = "2020001234";

describe("participants URL never carries a plaintext student ID", () => {
  it.each([ID, "2020-001234", " 2020 001 234 "])("drops %o from ?q= without a sealed token", (q) => {
    const qs = participantsQuery(EVENT, { ...NONE, q }, 2);
    expect(qs).toBe(`event=${EVENT}&page=2`);
    expect(qs.replace(/\D/g, "")).not.toContain("001234");
  });

  it("puts only the sealed token in the URL for a student-ID search", () => {
    const token = sealSearchTerm(ID);
    const qs = participantsQuery(EVENT, { ...NONE, q: ID, section: "BSN-1A" }, 3, token);
    expect(new URLSearchParams(qs).get("qs")).toBe(token);
    expect(new URLSearchParams(qs).has("q")).toBe(false);
    expect(qs).not.toContain(ID);
    expect(qs).toContain("section=BSN-1A");
  });

  it("keeps reference-code searches as a readable ?q= (a sealed token is ignored)", () => {
    expect(participantsQuery(EVENT, { ...NONE, q: "SA-K7QM" }, 1, "unused")).toBe(`event=${EVENT}&q=SA-K7QM`);
  });
});

describe("sealed search tokens", () => {
  it("round-trip, and never contain or repeat the ID", () => {
    const a = sealSearchTerm(ID);
    const b = sealSearchTerm(ID);
    expect(a).not.toBe(b);
    expect(a).not.toContain(ID);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(openSearchTerm(a)).toBe(ID);
  });

  it("reject tampered, malformed and expired tokens", () => {
    const t = sealSearchTerm(ID, 1_000);
    const flipped = (t[20] === "A" ? "B" : "A");
    expect(openSearchTerm(t.slice(0, 20) + flipped + t.slice(21), 2_000)).toBeNull();
    expect(openSearchTerm("not a token!", 2_000)).toBeNull();
    expect(openSearchTerm("", 2_000)).toBeNull();
    expect(openSearchTerm(t, 2_000)).toBe(ID);
    expect(openSearchTerm(t, 1_000 + 12 * 60 * 60 * 1000 + 1)).toBeNull();
  });
});

describe("sealParticipantSearchAction", () => {
  beforeEach(() => requirePermission.mockReset().mockResolvedValue({ role: "admin" }));

  it("seals a student ID for staff who can view participants", async () => {
    const res = await sealParticipantSearchAction(" 2020-001234 ");
    expect(requirePermission).toHaveBeenCalledWith("participants.view");
    expect(res.ok).toBe(true);
    if (res.ok) expect(openSearchTerm(res.token)).toBe("2020-001234");
  });

  it("refuses anything that isn't a student-ID search", async () => {
    expect(await sealParticipantSearchAction("SA-K7QM")).toMatchObject({ ok: false });
    expect(await sealParticipantSearchAction(42)).toMatchObject({ ok: false });
  });

  it("refuses without permission and seals nothing", async () => {
    requirePermission.mockRejectedValueOnce(new Forbidden());
    expect(await sealParticipantSearchAction(ID)).toEqual({ ok: false, error: "You don't have permission to search participants." });
  });
});
