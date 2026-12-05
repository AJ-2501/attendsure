import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readVerifiedUser, VERIFIED_USER_HEADER } from "@/lib/auth/verified-user";

const getClaims = vi.fn();
const getUser = vi.fn();
const createServerClient = vi.fn(() => ({ auth: { getClaims, getUser } }));
vi.mock("@supabase/ssr", () => ({ createServerClient }));

const revalidatePath = vi.fn();
const revalidateTag = vi.fn();
class Redirect extends Error {
  constructor(public url: string) {
    super(url);
  }
}
vi.mock("next/cache", () => ({ revalidatePath, revalidateTag, unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
const createEvent = vi.fn();
vi.mock("@/lib/auth/session", () => ({ requirePermission: vi.fn(async () => ({ profileId: "staff1" })), AuthError: class extends Error {} }));
vi.mock("@/lib/services/events", () => ({ createEvent, deleteEvent: vi.fn(), getEventById: vi.fn(), updateEvent: vi.fn(), PUBLIC_EVENTS_TAG: "public-events" }));

const { proxy } = await import("@/proxy");
const { createEventAction } = await import("@/app/admin/events/actions");

const withSession = (path: string) =>
  new NextRequest(`http://localhost${path}`, { headers: { cookie: "sb-project-auth-token=abc" } });
/** The verified user the proxy forwarded to the render (decoded from its signed header). */
const forwardedUser = (res: Response) => readVerifiedUser(res.headers.get(`x-middleware-request-${VERIFIED_USER_HEADER}`));

describe("proxy session check", () => {
  beforeEach(() => vi.clearAllMocks());

  it("verifies the session with getClaims (no getUser round trip) and forwards the user", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "u1", email: "jdcruz.student@ua.edu.ph" } }, error: null });
    const res = await proxy(withSession("/me"));
    expect(getClaims).toHaveBeenCalledOnce();
    expect(getUser).not.toHaveBeenCalled();
    expect(forwardedUser(res)).toEqual({ id: "u1", email: "jdcruz.student@ua.edu.ph" });
  });

  it("skips session work entirely on the OAuth callback", async () => {
    const res = await proxy(withSession("/auth/callback?code=xyz"));
    expect(createServerClient).not.toHaveBeenCalled();
    expect(forwardedUser(res)).toBeNull();
  });

  it("never trusts a client-supplied verified-user header", async () => {
    const req = new NextRequest("http://localhost/auth/callback", { headers: { [VERIFIED_USER_HEADER]: "forged.value" } });
    const res = await proxy(req);
    expect(res.headers.get(`x-middleware-request-${VERIFIED_USER_HEADER}`)).toBeNull();
  });
});

describe("createEventAction", () => {
  beforeEach(() => vi.clearAllMocks());
  const valid = {
    name: "Nursing Week",
    venue: "Gym",
    timezone: "Asia/Manila",
    registrationOpensAt: "2026-10-25T08:00:00Z",
    registrationClosesAt: "2026-10-31T17:00:00Z",
    timeInOpensAt: "2026-11-01T07:30:00Z",
    timeInClosesAt: "2026-11-01T09:00:00Z",
    timeInQrTtlMinutes: 15,
    timeOutQrTtlMinutes: 15,
    capacity: 100,
    status: "draft",
  };
  const run = async (data: unknown) => {
    try {
      return await createEventAction(data);
    } catch (e) {
      if (e instanceof Redirect) return e.url;
      throw e;
    }
  };

  it("redirects straight to the new event and leaves public pages alone for a draft", async () => {
    createEvent.mockResolvedValue({ id: "e1", status: "draft" });
    expect(await run(valid)).toBe("/admin/events/e1?saved=1");
    expect(revalidateTag).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/events");
  });

  it("refreshes the public event list when the new event is published", async () => {
    createEvent.mockResolvedValue({ id: "e2", status: "published" });
    expect(await run({ ...valid, status: "published" })).toBe("/admin/events/e2?saved=1");
    expect(revalidateTag).toHaveBeenCalledWith("public-events", { expire: 0 });
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("returns field errors without creating anything", async () => {
    const r = await run({ ...valid, name: "" });
    expect(r).toMatchObject({ ok: false, fields: { name: expect.any(Array) } });
    expect(createEvent).not.toHaveBeenCalled();
  });
});
