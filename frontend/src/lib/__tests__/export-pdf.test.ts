import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { FIELD, tdesEncrypt } from "@/lib/crypto/tdes";
import { studentIdDigest } from "@/lib/crypto/tokens";
import { makeFakeDb, type DbCall, type DbResult } from "./helpers/fake-db";

const EVENT = "3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c";
const STAFF = "staff1";
const CODE = "ABCD2345";

class Forbidden extends Error {}
const requirePermission = vi.fn();
const checkRateLimit = vi.fn();
const getEventById = vi.fn();
const sendMail = vi.fn();
const createTransport = vi.fn(() => ({ sendMail }));
let resolve: (c: DbCall) => DbResult = () => ({});
const fake = makeFakeDb((c) => resolve(c));

vi.mock("@/lib/auth/session", () => ({ requirePermission, AuthError: Forbidden }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit }));
vi.mock("@/lib/services/events", () => ({ getEventById }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => fake.db }));
vi.mock("nodemailer", () => ({ createTransport }));

const { POST } = await import("@/app/api/reports/export/route");
const { GET: startVerify } = await import("@/app/api/auth/export-verify/route");
const { GET: verifyCallback } = await import("@/app/api/auth/export-verify/callback/route");
const { GET: verifyStatus } = await import("@/app/api/auth/export-verify/status/route");
const { POST: clearVerify } = await import("@/app/api/auth/export-verify/clear/route");
const { PDF_COLUMNS, surnameSortKey } = await import("@/lib/services/attendance");
const ev = await import("@/lib/auth/export-verify");

const REG = {
  id: "r1",
  reference_code: "SA-ABCD-EFGH",
  participant_name_encrypted: tdesEncrypt("Juan Dela Cruz", FIELD.name),
  student_id_encrypted: tdesEncrypt("2020001234", FIELD.studentId),
  section: "BSN-1A",
  year_level: "1st Year",
  department: "College of Nursing",
  registration_status: "registered",
  registered_at: "2026-11-01T01:00:00Z",
  attendance_records: { time_in_at: "2026-11-10T01:05:00Z", time_out_at: null, status: "checked_in" },
};

const CODE_ROW = {
  id: "ver1",
  verified_email: "maria.santos@ua.edu.ph",
  verified_name: "Maria Santos",
  code_hash: "",
  attempts: 0,
  expires_at: "",
  used_at: null as string | null,
};

/** A signed verifier cookie, as the callback sets it. */
const verifierCookie = (patch: Partial<{ verificationId: string; staffProfileId: string; verifiedEmail: string; verifiedName: string }> = {}, ttl = 600) =>
  ev.sealCookie(
    "export-verifier",
    { verificationId: "ver1", staffProfileId: STAFF, verifiedEmail: "maria.santos@ua.edu.ph", verifiedName: "Maria Santos", ...patch },
    ttl,
  );

const post = (body: unknown, cookie: string | null = verifierCookie()) =>
  POST(
    new NextRequest("http://localhost/api/reports/export", {
      method: "POST",
      body: JSON.stringify(body),
      headers: cookie ? { cookie: `${ev.EXPORT_VERIFIER_COOKIE}=${cookie}` } : {},
    }),
  );
const VALID = { eventId: EVENT, accessCode: "abcd-2345", reason: "Submitting attendance to the Dean" };
const audits = () => fake.calls.filter((c) => c.table === "attendance_audit_logs" && c.op === "insert");
const registrationReads = () => fake.calls.filter((c) => c.table === "registrations");
const codeUpdates = () => fake.calls.filter((c) => c.table === "export_verification_codes" && c.op === "update");
const clearsVerifier = (res: Response) => /as_export_verifier=;.*Max-Age=0/i.test(res.headers.get("set-cookie") ?? "");

/** The text drawn on a jsPDF document: every (Flate-compressed) content stream, inflated. */
function pdfText(bytes: ArrayBuffer): string {
  const buf = Buffer.from(bytes);
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const start = buf.indexOf("stream", at);
    if (start === -1) break;
    const dataStart = start + (buf[start + 6] === 0x0d ? 8 : 7);
    const end = buf.indexOf("endstream", dataStart);
    try {
      out.push(inflateSync(buf.subarray(dataStart, end)).toString("latin1"));
    } catch {
      out.push(buf.subarray(dataStart, end).toString("latin1"));
    }
    at = end + 9;
  }
  // Literal parentheses inside a PDF string are escaped: "\(".
  return out.join("\n").replace(/\\([()\\])/g, "$1");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fake.calls.length = 0;
  requirePermission.mockResolvedValue({ profileId: STAFF, role: "event_admin" });
  checkRateLimit.mockResolvedValue(true);
  getEventById.mockResolvedValue({
    id: EVENT,
    name: "Nursing Week 2026!",
    venue: "UA Main Auditorium",
    timezone: "Asia/Manila",
    starts_at: "2026-11-10T00:00:00Z",
    ends_at: "2026-11-10T04:00:00Z",
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("surnameSortKey", () => {
  it.each([
    ["Juan Dela Cruz", "Dela Cruz"],
    ["Juan P. Dela Cruz", "Dela Cruz"],
    ["Maria Clara de la Cruz", "de la Cruz"],
    ["Ana de los Reyes", "de los Reyes"],
    ["Pedro Del Rosario", "Del Rosario"],
    ["Jose San Juan", "San Juan"],
    ["Rosa Sta. Maria", "Sta. Maria"],
    ["Luz Santa Ana", "Santa Ana"],
    ["Andres Bonifacio", "Bonifacio"],
    ["Andres Bonifacio Jr.", "Bonifacio"],
    ["Andres Bonifacio jr", "Bonifacio"],
    ["Jose Rizal III", "Rizal"],
    ["Juan Dela Cruz, Jr.", "Dela Cruz"],
    ["Cruz, Juan", "Cruz"],
    ["Dela Cruz, Juan P.", "Dela Cruz"],
    ["  Juan   Santos  ", "Santos"],
    ["Madonna", "Madonna"],
    ["De Leon", "Leon"], // the first word is always a given name
    ["", ""],
  ])("files %o under %o", (name, key) => {
    expect(surnameSortKey(name)).toBe(key);
  });
});

describe("export verification helpers", () => {
  it("signs cookies and rejects tampered, expired or other-kind values", () => {
    const raw = ev.sealCookie("export-verifier", { a: 1 }, 60);
    expect(ev.openCookie<{ a: number }>("export-verifier", raw)?.a).toBe(1);
    expect(ev.openCookie("export-oauth", raw)).toBeNull();
    const [payload, mac] = raw.split(".");
    const forged = Buffer.from(JSON.stringify({ a: 2, exp: Date.now() + 60_000 })).toString("base64url");
    expect(ev.openCookie("export-verifier", `${forged}.${mac}`)).toBeNull();
    expect(ev.openCookie("export-verifier", `${payload}.${mac}x`)).toBeNull();
    expect(ev.openCookie("export-verifier", ev.sealCookie("export-verifier", { a: 1 }, -1))).toBeNull();
    expect(ev.openCookie("export-verifier", undefined)).toBeNull();
  });

  it("only accepts a verifier issued to the same staff member", () => {
    expect(ev.readExportVerifier(verifierCookie(), STAFF)?.verifiedEmail).toBe("maria.santos@ua.edu.ph");
    expect(ev.readExportVerifier(verifierCookie(), "someone-else")).toBeNull();
  });

  it.each([
    ["maria.santos@ua.edu.ph", true, true, "ok"],
    ["MARIA@UA.EDU.PH", true, true, "ok"],
    ["juan.student@ua.edu.ph", true, true, "ok"],
    ["juan.student@ua.edu.ph", true, false, "student"],
    ["maria@ua.edu.ph", false, true, "unverified"],
    ["maria@ua.edu.ph", "true", true, "unverified"],
    ["maria@gmail.com", true, true, "domain"],
    ["maria@ua.edu.ph.evil.com", true, true, "domain"],
    ["maria@sub.ua.edu.ph", true, true, "domain"],
    [undefined, true, true, "domain"],
  ])("checks %o (verified %o, students allowed %o) → %o", (email, verified, allowStudents, result) => {
    expect(ev.checkExportEmail(email, verified, allowStudents as boolean)).toBe(result);
  });

  it("only lets listed accounts verify when an allowlist is set", () => {
    const allowed = ["ajdcruz.student@ua.edu.ph", "maria@ua.edu.ph"];
    expect(ev.checkExportEmail("AJDCruz.Student@ua.edu.ph", true, false, allowed)).toBe("ok");
    expect(ev.checkExportEmail("maria@ua.edu.ph", true, true, allowed)).toBe("ok");
    expect(ev.checkExportEmail("juan@ua.edu.ph", true, true, allowed)).toBe("not_allowed");
    expect(ev.checkExportEmail("ajdcruz.student@ua.edu.ph", false, true, allowed)).toBe("unverified");
    expect(ev.checkExportEmail("ajdcruz@gmail.com", true, true, allowed)).toBe("domain");
  });

  it("uses Google's name, else one formatted from the address", () => {
    expect(ev.verifiedNameFrom("  Maria   Santos ", "x@ua.edu.ph")).toBe("Maria Santos");
    expect(ev.verifiedNameFrom(undefined, "maria.dela-cruz@ua.edu.ph")).toBe("Maria Dela Cruz");
    expect(ev.verifiedNameFrom("", "juan.santos.student@ua.edu.ph")).toBe("Juan Santos");
  });

  it("issues unambiguous 8-character codes and compares them however they are typed", () => {
    for (let i = 0; i < 50; i++) expect(ev.newAccessCode()).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    const hash = ev.hashAccessCode(CODE);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ev.accessCodeMatches("abcd-2345", hash)).toBe(true);
    expect(ev.accessCodeMatches(" ABCD 2345 ", hash)).toBe(true);
    expect(ev.accessCodeMatches("ABCD2346", hash)).toBe(false);
    expect(ev.accessCodeMatches(CODE, "not-hex")).toBe(false);
  });

  it("returns to the page with its filters, never off-site or outside /admin", () => {
    expect(ev.exportReturnTo("/admin/participants?event=e&section=BSN-1A")).toBe("/admin/participants?event=e&section=BSN-1A");
    expect(ev.exportReturnTo("https://evil.com")).toBe("/admin/participants");
    expect(ev.exportReturnTo("//evil.com")).toBe("/admin/participants");
    expect(ev.exportReturnTo("/me")).toBe("/admin/participants");
    expect(ev.withExportOutcome("/admin/reports?event=e&exportVerify=error&exportVerifyError=state&section=BSN-1A", { exportVerify: "sent" })).toBe(
      "/admin/reports?event=e&section=BSN-1A&exportVerify=sent",
    );
  });
});

describe("GET /api/auth/export-verify", () => {
  beforeEach(() => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "client-id");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "client-secret");
  });
  const start = (returnTo?: string) =>
    startVerify(new NextRequest(`http://localhost/api/auth/export-verify${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`));

  it("requires records.decrypt and redirects to Google with state, PKCE S256 and the ua.edu.ph hint", async () => {
    const res = await start("/admin/participants?event=e&section=BSN-1A");
    expect(requirePermission).toHaveBeenCalledWith("records.decrypt");
    const loc = new URL(res.headers.get("location")!);
    expect(`${loc.origin}${loc.pathname}`).toBe(ev.GOOGLE_AUTH_URL);
    expect(loc.searchParams.get("hd")).toBe("ua.edu.ph");
    expect(loc.searchParams.get("prompt")).toBe("select_account");
    expect(loc.searchParams.get("scope")).toBe("openid email profile");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("redirect_uri")).toBe("http://localhost/api/auth/export-verify/callback");

    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/as_export_oauth=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/api\/auth\/export-verify/);
    const saved = ev.openCookie<{ state: string; codeVerifier: string; returnTo: string; staffProfileId: string }>(
      "export-oauth",
      decodeURIComponent(cookie.match(/as_export_oauth=([^;]+)/)![1]),
    )!;
    expect(saved).toMatchObject({ state: loc.searchParams.get("state"), returnTo: "/admin/participants?event=e&section=BSN-1A", staffProfileId: STAFF });
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(saved.codeVerifier).digest("base64url")).toBe(loc.searchParams.get("code_challenge"));
  });

  it("falls back to the Participants page for an unsafe returnTo", async () => {
    const res = await start("https://evil.com/");
    const raw = decodeURIComponent(res.headers.get("set-cookie")!.match(/as_export_oauth=([^;]+)/)![1]);
    expect(ev.openCookie<{ returnTo: string }>("export-oauth", raw)?.returnTo).toBe("/admin/participants");
  });

  it("sends the admin back with an error when Google isn't configured", async () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "");
    const res = await start("/admin/reports?event=e");
    expect(res.headers.get("location")).toBe("http://localhost/admin/reports?event=e&exportVerify=error&exportVerifyError=unavailable");
  });

  it("fails closed in production when the code can't be emailed (no Resend key)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESEND_API_KEY", "");
    const res = await start("/admin/reports?event=e");
    expect(res.headers.get("location")).toContain("exportVerifyError=email");
    expect(res.headers.get("set-cookie") ?? "").not.toMatch(/as_export_oauth=[^;]/);
  });
});

describe("GET /api/auth/export-verify/callback", () => {
  let google: { email?: unknown; email_verified?: unknown; name?: unknown };
  let fetchMock: ReturnType<typeof vi.fn>;
  let codeLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "client-id");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "client-secret");
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("SMTP_USER", "");
    vi.stubEnv("SMTP_PASS", "");
    vi.stubEnv("EXPORT_EMAIL_FROM", "");
    vi.stubEnv("EXPORT_ALLOW_STUDENT_EMAILS", "");
    vi.stubEnv("EXPORT_ALLOWED_EMAILS", "");
    sendMail.mockReset().mockResolvedValue({ messageId: "m1" });
    createTransport.mockClear();
    google = { email: "Maria.Santos@ua.edu.ph", email_verified: true, name: "Maria Santos" };
    fetchMock = vi.fn(async (url: string) => {
      if (url === ev.GOOGLE_TOKEN_URL) return Response.json({ access_token: "at" });
      if (url === ev.GOOGLE_USERINFO_URL) return Response.json(google);
      if (url === ev.RESEND_URL) return Response.json({ id: "email1" });
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    codeLog = vi.spyOn(console, "info").mockImplementation(() => undefined);
    resolve = (c) => (c.table === "export_verification_codes" ? { data: { id: "ver1" } } : {});
  });
  afterEach(() => codeLog.mockRestore());

  const oauthCookie = (patch: Partial<{ state: string; staffProfileId: string; returnTo: string }> = {}) =>
    ev.sealCookie("export-oauth", { state: "st", codeVerifier: "cv", returnTo: "/admin/participants?event=e&section=BSN-1A", staffProfileId: STAFF, ...patch }, 600);
  const callback = (qs = "code=c&state=st", cookie: string | null = oauthCookie()) =>
    verifyCallback(
      new NextRequest(`http://localhost/api/auth/export-verify/callback?${qs}`, { headers: cookie ? { cookie: `${ev.EXPORT_OAUTH_COOKIE}=${cookie}` } : {} }),
    );
  const location = (res: Response) => {
    const u = new URL(res.headers.get("location")!);
    return `${u.pathname}${u.search}`;
  };
  const inserted = () => fake.calls.find((c) => c.table === "export_verification_codes" && c.op === "insert");

  it("verifies the Google account, stores only the code's hash, and returns with the filters kept", async () => {
    const before = Date.now();
    const res = await callback();
    expect(requirePermission).toHaveBeenCalledWith("records.decrypt");
    expect(location(res)).toBe("/admin/participants?event=e&section=BSN-1A&exportVerify=sent");

    // PKCE: the token exchange carries the verifier from the signed cookie.
    const tokenBody = new URLSearchParams(fetchMock.mock.calls.find(([u]) => u === ev.GOOGLE_TOKEN_URL)![1].body);
    expect(tokenBody.get("code_verifier")).toBe("cv");
    expect(tokenBody.get("redirect_uri")).toBe("http://localhost/api/auth/export-verify/callback");

    const row = inserted()!.payload as Record<string, string>;
    expect(row).toMatchObject({ staff_profile_id: STAFF, verified_email: "maria.santos@ua.edu.ph", verified_name: "Maria Santos" });
    const expires = Date.parse(row.expires_at);
    expect(expires - before).toBeGreaterThanOrEqual(10 * 60_000 - 1000);
    expect(expires - before).toBeLessThanOrEqual(10 * 60_000 + 1000);
    // Development without Resend: the code is printed, and only its hash is stored.
    const code = String(codeLog.mock.calls[0][0]).match(/([A-Z0-9]{4})-([A-Z0-9]{4})/)!.slice(1).join("");
    expect(row.code_hash).toBe(ev.hashAccessCode(code));
    expect(JSON.stringify(row)).not.toContain(code);

    const cookies = res.headers.get("set-cookie")!;
    expect(cookies).toMatch(/as_export_oauth=;/);
    const verifier = ev.readExportVerifier(decodeURIComponent(cookies.match(/as_export_verifier=([^;]+)/)![1]), STAFF);
    expect(verifier).toMatchObject({ verificationId: "ver1", verifiedEmail: "maria.santos@ua.edu.ph", verifiedName: "Maria Santos" });
    expect(verifier!.exp - before).toBeLessThanOrEqual(10 * 60_000 + 1000);
  });

  it("emails the code through Resend when configured", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EXPORT_EMAIL_FROM", "AttendSure <no-reply@example.edu>");
    await callback();
    const [, init] = fetchMock.mock.calls.find(([u]) => u === ev.RESEND_URL)!;
    expect(init.headers.Authorization).toBe("Bearer re_test");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ from: "AttendSure <no-reply@example.edu>", to: ["maria.santos@ua.edu.ph"] });
    expect(body.text).toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(codeLog).not.toHaveBeenCalled();
  });

  it("emails the code through SMTP (e.g. a Gmail app password) when configured, ahead of Resend", async () => {
    vi.stubEnv("SMTP_USER", "attendsure.mailer@gmail.com");
    vi.stubEnv("SMTP_PASS", "abcd efgh ijkl mnop");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const res = await callback();
    expect(location(res)).toContain("exportVerify=sent");
    expect(createTransport).toHaveBeenCalledWith({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: "attendsure.mailer@gmail.com", pass: "abcdefghijklmnop" },
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: "AttendSure <attendsure.mailer@gmail.com>", to: "maria.santos@ua.edu.ph", text: expect.stringMatching(/[A-Z0-9]{4}-[A-Z0-9]{4}/) }),
    );
    expect(fetchMock.mock.calls.some(([u]) => u === ev.RESEND_URL)).toBe(false);
    expect(codeLog).not.toHaveBeenCalled();
  });

  it("refuses a Google account that isn't on EXPORT_ALLOWED_EMAILS, without storing or sending a code", async () => {
    vi.stubEnv("EXPORT_ALLOWED_EMAILS", "ajdcruz.student@ua.edu.ph, cjbmangune.student@ua.edu.ph");
    const res = await callback();
    expect(location(res)).toContain("exportVerify=error&exportVerifyError=not_allowed");
    expect(inserted()).toBeUndefined();
    expect(codeLog).not.toHaveBeenCalled();

    google = { email: "CJBMangune.student@ua.edu.ph", email_verified: true };
    expect(location(await callback())).toContain("exportVerify=sent");
  });

  it("returns an error and no verifier when SMTP rejects the message", async () => {
    vi.stubEnv("SMTP_USER", "attendsure.mailer@gmail.com");
    vi.stubEnv("SMTP_PASS", "wrong");
    sendMail.mockRejectedValue(new Error("Invalid login: 535-5.7.8 Username and Password not accepted"));
    const res = await callback();
    expect(location(res)).toContain("exportVerify=error&exportVerifyError=email");
    expect(res.headers.get("set-cookie")).not.toMatch(/as_export_verifier=[^;]/);
  });

  it("returns an error and no verifier when the email can't be sent", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    fetchMock.mockImplementation(async (url: string) =>
      url === ev.RESEND_URL ? new Response("down", { status: 500 }) : url === ev.GOOGLE_TOKEN_URL ? Response.json({ access_token: "at" }) : Response.json(google),
    );
    const res = await callback();
    expect(location(res)).toContain("exportVerify=error&exportVerifyError=email");
    expect(res.headers.get("set-cookie")).not.toMatch(/as_export_verifier=[^;]/);
  });

  it("falls back to a name formatted from the address", async () => {
    google = { email: "juan.dela-cruz@ua.edu.ph", email_verified: true };
    await callback();
    expect(inserted()!.payload).toMatchObject({ verified_name: "Juan Dela Cruz" });
  });

  it.each([
    ["a wrong state", "code=c&state=other", undefined],
    ["a missing OAuth cookie", "code=c&state=st", null],
  ])("rejects %s (CSRF) without calling Google", async (_label, qs, cookie) => {
    const res = await callback(qs, cookie === undefined ? oauthCookie() : cookie);
    expect(location(res)).toContain("exportVerifyError=state");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a flow started by another staff member", async () => {
    const res = await callback("code=c&state=st", oauthCookie({ staffProfileId: "other" }));
    expect(location(res)).toContain("exportVerifyError=state");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a cancelled consent screen", async () => {
    const res = await callback("error=access_denied&state=st");
    expect(location(res)).toBe("/admin/participants?event=e&section=BSN-1A&exportVerify=error&exportVerifyError=cancelled");
  });

  it.each([
    [{ email: "maria@gmail.com", email_verified: true }, "domain"],
    [{ email: "maria@ua.edu.ph", email_verified: false }, "unverified"],
  ])("refuses %o", async (info, reason) => {
    google = info;
    const res = await callback();
    expect(location(res)).toContain(`exportVerifyError=${reason}`);
    expect(inserted()).toBeUndefined();
  });

  it("allows student accounts by default, and refuses them when EXPORT_ALLOW_STUDENT_EMAILS=false", async () => {
    google = { email: "juan.student@ua.edu.ph", email_verified: true, name: "Juan" };
    expect(location(await callback())).toContain("exportVerify=sent");
    vi.stubEnv("EXPORT_ALLOW_STUDENT_EMAILS", "false");
    fake.calls.length = 0;
    expect(location(await callback())).toContain("exportVerifyError=student");
    expect(inserted()).toBeUndefined();
  });

  it("reports a failed token exchange", async () => {
    fetchMock.mockImplementation(async () => new Response("bad", { status: 400 }));
    expect(location(await callback())).toContain("exportVerifyError=oauth");
  });
});

describe("export verification status and reset", () => {
  it("reports a live verification for this staff member only", async () => {
    const status = (cookie?: string) =>
      verifyStatus(new NextRequest("http://localhost/api/auth/export-verify/status", { headers: cookie ? { cookie: `as_export_verifier=${cookie}` } : {} }));
    const yes = await (await status(verifierCookie())).json();
    expect(yes.data).toMatchObject({ verified: true, verifiedEmail: "maria.santos@ua.edu.ph", verifiedName: "Maria Santos" });
    expect((await (await status(verifierCookie({ staffProfileId: "other" }))).json()).data).toEqual({ verified: false });
    expect((await (await status()).json()).data).toEqual({ verified: false });
  });

  it("clears the verifier, refusing cross-site requests", async () => {
    const res = await clearVerify(new NextRequest("http://localhost/api/auth/export-verify/clear", { method: "POST", headers: { origin: "http://localhost" } }));
    expect(clearsVerifier(res)).toBe(true);
    const cross = await clearVerify(new NextRequest("http://localhost/api/auth/export-verify/clear", { method: "POST", headers: { origin: "https://evil.com" } }));
    expect(cross.status).toBe(403);
  });
});

describe("POST /api/reports/export", () => {
  let codeRow: typeof CODE_ROW | null;
  let claim: DbResult;
  let regs: unknown[];

  beforeEach(() => {
    codeRow = { ...CODE_ROW, code_hash: ev.hashAccessCode(CODE), expires_at: new Date(Date.now() + 5 * 60_000).toISOString() };
    claim = { data: { id: "ver1" } };
    regs = [REG, { ...REG, reference_code: "SA-ZZZZ-ZZZZ", participant_name_encrypted: tdesEncrypt("Ana Bautista", FIELD.name) }];
    resolve = (c) => {
      if (c.table === "export_verification_codes") return c.op === "update" && c.filters.some(([n]) => n === "is") ? claim : c.op === "update" ? {} : { data: codeRow };
      if (c.table === "participant_list_view") return { count: regs.length };
      if (c.table === "registrations") return { data: regs };
      return {};
    };
  });

  it("requires the records.decrypt permission", async () => {
    await post(VALID);
    expect(requirePermission).toHaveBeenCalledWith("records.decrypt");
  });

  it("returns 429 when the staff member exceeds the export rate limit", async () => {
    checkRateLimit.mockResolvedValue(false);
    const res = await post(VALID);
    expect(res.status).toBe(429);
    expect(checkRateLimit).toHaveBeenCalledWith("export", STAFF, false);
    expect(audits()).toHaveLength(0);
    expect(registrationReads()).toHaveLength(0);
  });

  it.each([
    [{ ...VALID, reason: "no" }, "reason"],
    [{ ...VALID, accessCode: "" }, "accessCode"],
    [{ ...VALID, accessCode: "ABC" }, "accessCode"],
    [{ ...VALID, accessCode: undefined }, "accessCode"],
    [{ ...VALID, eventId: "nope" }, "eventId"],
  ])("rejects an invalid request (%o) before decrypting anything", async (body, field) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect((await res.json()).error.fields[field]).toBeDefined();
    expect(audits()).toHaveLength(0);
    expect(registrationReads()).toHaveLength(0);
  });

  describe("Google verifier cookie", () => {
    it.each([
      ["missing", null],
      ["issued to another staff member", verifierCookie({ staffProfileId: "other" })],
      ["expired", verifierCookie({}, -1)],
      ["tampered with", `${verifierCookie().split(".")[0]}.forged`],
    ])("refuses an export when it is %s", async (_label, cookie) => {
      const res = await post(VALID, cookie);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("VERIFICATION_REQUIRED");
      expect(fake.calls.filter((c) => c.table === "export_verification_codes")).toHaveLength(0);
      expect(audits()).toHaveLength(0);
      expect(registrationReads()).toHaveLength(0);
    });

    it("refuses a verifier whose code row isn't this staff member's", async () => {
      codeRow = null;
      const res = await post(VALID);
      expect(res.status).toBe(401);
      expect(clearsVerifier(res)).toBe(true);
      const read = fake.calls.find((c) => c.table === "export_verification_codes")!;
      expect(read.filters).toEqual(expect.arrayContaining([["eq", "id", "ver1"], ["eq", "staff_profile_id", STAFF]]));
    });
  });

  describe("access code", () => {
    it("counts a wrong code and says how many attempts are left", async () => {
      codeRow!.attempts = 2;
      const res = await post({ ...VALID, accessCode: "WXYZ9876" });
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error.code).toBe("INVALID_ACCESS_CODE");
      expect(json.error.fields.accessCode[0]).toMatch(/2 attempts left/);
      expect(codeUpdates()[0].payload).toEqual({ attempts: 3 });
      expect(clearsVerifier(res)).toBe(false);
      expect(audits()).toHaveLength(0);
      expect(registrationReads()).toHaveLength(0);
    });

    it("locks the code on the fifth wrong attempt", async () => {
      codeRow!.attempts = 4;
      const res = await post({ ...VALID, accessCode: "WXYZ9876" });
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("ACCESS_CODE_LOCKED");
      expect(codeUpdates()[0].payload).toEqual({ attempts: 5 });
      expect(clearsVerifier(res)).toBe(true);
    });

    it.each([
      ["locked after 5 attempts", { attempts: 5 }, "ACCESS_CODE_LOCKED"],
      ["expired", { expires_at: new Date(Date.now() - 1000).toISOString() }, "ACCESS_CODE_EXPIRED"],
      ["already used", { used_at: new Date().toISOString() }, "ACCESS_CODE_USED"],
    ])("refuses a code that is %s, even when typed correctly", async (_label, patch, code) => {
      Object.assign(codeRow!, patch);
      const res = await post(VALID);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe(code);
      expect(clearsVerifier(res)).toBe(true);
      expect(codeUpdates()).toHaveLength(0);
      expect(audits()).toHaveLength(0);
      expect(registrationReads()).toHaveLength(0);
    });

    it("claims the code atomically, so only one request can use it", async () => {
      await post(VALID);
      const claimCall = codeUpdates()[0];
      expect(claimCall.payload).toMatchObject({ used_at: expect.any(String) });
      expect(claimCall.filters).toEqual(expect.arrayContaining([["eq", "id", "ver1"], ["is", "used_at", null]]));
    });

    it("refuses the losing request of a race for the same code", async () => {
      claim = { data: null };
      const res = await post(VALID);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("ACCESS_CODE_USED");
      expect(audits()).toHaveLength(0);
      expect(registrationReads()).toHaveLength(0);
    });
  });

  it("fails closed (503) when the audit entry can't be written", async () => {
    const base = resolve;
    resolve = (c) => (c.table === "attendance_audit_logs" ? { error: { message: "down" } } : base(c));
    const res = await post(VALID);
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("AUDIT_UNAVAILABLE");
    expect(registrationReads()).toHaveLength(0);
  });

  it("returns 404 for an event that no longer exists, without using the code or logging an export", async () => {
    getEventById.mockResolvedValue(null);
    const res = await post(VALID);
    expect(res.status).toBe(404);
    expect(codeUpdates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("logs the verified exporter and reason, then returns a decrypted PDF and ends the verification", async () => {
    const res = await post(VALID);
    expect(res.status).toBe(200);
    expect(audits()[0].payload).toEqual({
      event_id: EVENT,
      actor_user_id: STAFF,
      action: "report.export_pdf",
      reason: "Submitting attendance to the Dean",
      metadata: {
        verified_email: "maria.santos@ua.edu.ph",
        verified_name: "Maria Santos",
        format: "pdf",
        filters: { department: null, year_level: null, section: null, status: null, q: null },
        row_count: 2,
      },
    });
    // The code is claimed before the audit entry, and both before anything is read for decryption.
    const order = fake.calls.map((c) => `${c.table}:${c.op}`);
    expect(order.indexOf("export_verification_codes:update")).toBeLessThan(order.indexOf("attendance_audit_logs:insert"));
    expect(order.indexOf("attendance_audit_logs:insert")).toBeLessThan(order.indexOf("registrations:select"));

    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Row-Count")).toBe("2");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="attendance-nursing-week-2026-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(clearsVerifier(res)).toBe(true);

    const bytes = await res.arrayBuffer();
    expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
    const text = pdfText(bytes);
    for (const col of PDF_COLUMNS.slice(1)) expect(text).toContain(`(${col})`);
    expect(text).toContain("Nursing Week 2026!");
    expect(text).toContain("UA Main Auditorium");
    expect(text).toContain("All participants");
    expect(text).toContain("Juan Dela Cruz");
    expect(text).toContain("2020001234");
    expect(text).toContain("Timed in");
    expect(text).toMatch(/Exported by Maria Santos \(maria\.santos@ua\.edu\.ph\)/);
    expect(text).toContain("Page 1 of 1");
    expect(text).not.toContain("v1.");
  });

  it("sorts rows alphabetically by surname (case-insensitive), then full name, then reference code", async () => {
    const reg = (ref: string, name: string) => ({ ...REG, reference_code: ref, participant_name_encrypted: tdesEncrypt(name, FIELD.name) });
    regs = [
      reg("SA-0001", "Maria Santos"),
      reg("SA-0002", "Juan Dela Cruz"),
      reg("SA-0003", "Ana de los Reyes"),
      reg("SA-0004", "Pedro Abad Jr."),
      reg("SA-0006", "Luis Bautista"),
      reg("SA-0005", "Luis Bautista"),
      reg("SA-0007", "Andres bautista"),
      reg("SA-0008", "Cruz, Ramon"),
    ];
    const text = pdfText(await (await post(VALID)).arrayBuffer());
    const expected = ["SA-0004", "SA-0007", "SA-0005", "SA-0006", "SA-0008", "SA-0003", "SA-0002", "SA-0001"];
    const positions = expected.map((ref) => text.indexOf(`(${ref})`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("repeats the header and the footer on every page of a long export", async () => {
    regs = Array.from({ length: 120 }, (_, i) => ({ ...REG, id: `r${i}`, reference_code: `SA-AAAA-${String(i).padStart(4, "0")}` }));
    const text = pdfText(await (await post(VALID)).arrayBuffer());
    const pages = Number(text.match(/Page 1 of (\d+)/)![1]);
    expect(pages).toBeGreaterThan(1);
    expect(text.split("(Student ID)").length - 1).toBe(pages);
    expect(text.split("Confidential").length - 1).toBe(pages);
  });

  describe("with the Participants filters applied", () => {
    const query = () => registrationReads()[0];
    const has = (...f: unknown[]) => query().filters.some((x) => JSON.stringify(x) === JSON.stringify(f));

    it("exports only the matching registrations, with the same rules as the list", async () => {
      const res = await post({ ...VALID, filters: { department: "College of Nursing", section: "bsn-2b", status: "completed" } });
      expect(res.status).toBe(200);
      expect(has("eq", "event_id", EVENT)).toBe(true);
      expect(has("eq", "department", "College of Nursing")).toBe(true);
      expect(has("eq", "section", "BSN-2B")).toBe(true);
      expect(query().columns).toContain("attendance_records!inner(");
      expect(has("eq", "attendance_records.status", "completed")).toBe(true);
      expect(has("neq", "registration_status", "cancelled")).toBe(true);
      // The audited row count uses the list's own filters.
      const count = fake.calls.find((c) => c.table === "participant_list_view")!;
      expect(count.filters).toEqual(expect.arrayContaining([["eq", "section", "BSN-2B"], ["eq", "attendance_status", "completed"]]));
      expect(res.headers.get("Content-Disposition")).toMatch(/filename="attendance-nursing-week-2026-bsn-2b-completed-\d{4}-\d{2}-\d{2}\.pdf"/);
      expect(pdfText(await res.arrayBuffer())).toContain("BSN-2B");
    });

    it("records the filters in the audit log, never a searched student ID itself", async () => {
      await post({ ...VALID, filters: { q: "2020-001234", department: "College of Pharmacy" } });
      expect(audits()[0].payload).toMatchObject({ metadata: { filters: { department: "College of Pharmacy", q: "[student ID]" } } });
      expect(JSON.stringify(audits()[0].payload)).not.toContain("2020001234");
      expect(has("eq", "student_id_lookup_digest", studentIdDigest("2020001234"))).toBe(true);
    });

    it("exports an empty table for a search that can match nothing", async () => {
      regs = [];
      const res = await post({ ...VALID, filters: { q: "%%" } });
      expect(has("eq", "reference_code", "")).toBe(true);
      expect(res.headers.get("X-Row-Count")).toBe("0");
      expect(pdfText(await res.arrayBuffer())).toContain("No registrations match these filters.");
    });

    it("exports the whole event when no filters are sent", async () => {
      await post(VALID);
      expect(query().filters).toEqual([["eq", "event_id", EVENT], ["order", "registered_at"], ["order", "id"], ["range", 0, 999]]);
    });
  });

  it("reads every page of a large event instead of stopping at PostgREST's 1000-row limit", async () => {
    const page = (n: number) => Array.from({ length: n }, (_, i) => ({ ...REG, id: `r${i}`, reference_code: `SA-AAAA-${String(i).padStart(4, "0")}` }));
    const base = resolve;
    resolve = (c) => {
      if (c.table !== "registrations") return base(c);
      const range = c.filters.find(([name]) => name === "range") as [string, number, number] | undefined;
      const from = range?.[1] ?? 0;
      return { data: page(from >= 2000 ? 500 : 1000) };
    };
    const res = await post(VALID);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Row-Count")).toBe("2500");
    expect(registrationReads().map((c) => c.filters.find(([n]) => n === "range"))).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
      ["range", 2000, 2999],
    ]);
  }, 30_000);
});
