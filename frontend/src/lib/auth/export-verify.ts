/**
 * Verified PDF exports: who is at the keyboard is proven with a @ua.edu.ph Google account (a direct OAuth
 * 2.0 + PKCE flow, separate from Supabase Auth so the admin's session is never replaced) plus a single-use
 * access code emailed to that inbox. Server-only.
 *
 * - as_export_oauth: { state, codeVerifier, returnTo, staffProfileId } between the redirect to Google and
 *   the callback (CSRF state + PKCE verifier never leave the server unsigned).
 * - as_export_verifier: { verificationId, staffProfileId, verifiedEmail, verifiedName } after the callback,
 *   naming the export_verification_codes row the emailed code must match.
 *
 * Both are HttpOnly, short-lived and HMAC-signed with a server-only secret; each kind has its own key so
 * one can never be replayed as the other.
 */
import "server-only";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { exportVerifyEnv } from "@/lib/env";
import { safeNext } from "@/lib/safe-next";
import { log } from "@/lib/logger";

export const EXPORT_OAUTH_COOKIE = "as_export_oauth";
export const EXPORT_VERIFIER_COOKIE = "as_export_verifier";
/** The OAuth cookie is only ever needed by the callback below this path. */
export const EXPORT_OAUTH_PATH = "/api/auth/export-verify";
/** The verifier cookie is read by the status and export routes. */
export const EXPORT_VERIFIER_PATH = "/api";
export const OAUTH_TTL_SECONDS = 10 * 60;
export const VERIFIER_TTL_SECONDS = 10 * 60;
export const ACCESS_CODE_TTL_MS = 10 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;
export const DEFAULT_EXPORT_RETURN = "/admin/participants";
export const EXPORT_EMAIL_DOMAIN = "ua.edu.ph";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export const RESEND_URL = "https://api.resend.com/emails";

export type ExportOAuthState = { state: string; codeVerifier: string; returnTo: string; staffProfileId: string };
export type ExportVerifier = { verificationId: string; staffProfileId: string; verifiedEmail: string; verifiedName: string; exp: number };

type CookieKind = "export-oauth" | "export-verifier";

function cookieKey(kind: CookieKind): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!k) throw new Error("Missing required environment variable SUPABASE_SERVICE_ROLE_KEY");
  return `attendsure:${kind}:v1:${k}`;
}

const mac = (payload: string, kind: CookieKind) => createHmac("sha256", cookieKey(kind)).update(payload).digest("base64url");

/** `payload.mac`, with an expiry inside the signed payload (the cookie's Max-Age is only a hint to the browser). */
export function sealCookie<T extends object>(kind: CookieKind, value: T, ttlSeconds: number): string {
  const payload = Buffer.from(JSON.stringify({ ...value, exp: Date.now() + ttlSeconds * 1000 })).toString("base64url");
  return `${payload}.${mac(payload, kind)}`;
}

/** The signed value, or null when it is missing, tampered with, signed for another kind, or expired. */
export function openCookie<T>(kind: CookieKind, raw: string | null | undefined): (T & { exp: number }) | null {
  if (!raw) return null;
  const [payload, given, extra] = raw.split(".");
  if (!payload || !given || extra !== undefined) return null;
  const a = Buffer.from(mac(payload, kind));
  const b = Buffer.from(given);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!value || typeof value.exp !== "number" || value.exp <= Date.now()) return null;
    return value;
  } catch {
    return null;
  }
}

/** The verifier cookie, only when it belongs to this signed-in staff member and is still valid. */
export function readExportVerifier(raw: string | null | undefined, staffProfileId: string): ExportVerifier | null {
  const v = openCookie<ExportVerifier>("export-verifier", raw);
  if (!v || v.staffProfileId !== staffProfileId) return null;
  if (typeof v.verificationId !== "string" || typeof v.verifiedEmail !== "string" || typeof v.verifiedName !== "string") return null;
  return v;
}

/** HttpOnly, SameSite=Lax (the OAuth callback is a top-level navigation back from Google), Secure in production. */
export function cookieOptions(path: string, maxAge: number) {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path, maxAge };
}

/** PKCE (RFC 7636): a random verifier and its S256 challenge. */
export function newPkce() {
  const codeVerifier = randomBytes(32).toString("base64url");
  return { codeVerifier, codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url") };
}

export const newOAuthState = () => randomBytes(24).toString("base64url");

/** Where Google sends the user back (must be listed as an Authorized redirect URI on the OAuth client). */
export const exportCallbackUrl = (origin: string) => `${origin}/api/auth/export-verify/callback`;

/** Same-site path to return to after verifying; anything else falls back to the Participants page. */
export function exportReturnTo(raw: string | null | undefined): string {
  const next = safeNext(raw);
  return next && next.startsWith("/admin") ? next : DEFAULT_EXPORT_RETURN;
}

/**
 * `returnTo` with the verification outcome added, keeping its other query params (the applied filters) and
 * dropping a stale outcome from an earlier attempt.
 */
export function withExportOutcome(returnTo: string, outcome: { exportVerify: "sent" | "error"; reason?: string }): string {
  const url = new URL(returnTo, "https://same-origin.invalid");
  url.searchParams.delete("exportVerify");
  url.searchParams.delete("exportVerifyError");
  url.searchParams.set("exportVerify", outcome.exportVerify);
  if (outcome.reason) url.searchParams.set("exportVerifyError", outcome.reason);
  return `${url.pathname}${url.search}`;
}

// No 0/O or 1/I/L, so a code read off a phone is never ambiguous. 31^8 ≈ 8.5e11 combinations.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const ACCESS_CODE_LENGTH = 8;

export function newAccessCode(): string {
  let code = "";
  for (let i = 0; i < ACCESS_CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** "abcd-efgh" / "ABCD EFGH" → "ABCDEFGH": the email shows the code in two groups of four. */
export const normalizeAccessCode = (code: string) => code.normalize("NFKC").replace(/[\s-]+/g, "").toUpperCase();

export const hashAccessCode = (code: string) => createHash("sha256").update(normalizeAccessCode(code)).digest("hex");

/** Constant-time comparison of the typed code against the stored SHA-256 hex. */
export function accessCodeMatches(code: string, storedHash: string): boolean {
  const a = Buffer.from(hashAccessCode(code), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export type ExportEmailCheck = "ok" | "unverified" | "domain" | "student" | "not_allowed";

/**
 * Google's userinfo must vouch for a @ua.edu.ph address (the `hd` hint on the consent screen can be bypassed,
 * so this is the real check). With EXPORT_ALLOW_STUDENT_EMAILS=false, *.student@ua.edu.ph accounts are refused;
 * with EXPORT_ALLOWED_EMAILS set, only the listed accounts pass.
 */
export function checkExportEmail(email: unknown, emailVerified: unknown, allowStudentEmails: boolean, allowedEmails: readonly string[] = []): ExportEmailCheck {
  if (typeof email !== "string") return "domain";
  const e = email.trim().toLowerCase();
  if (!/^[^\s@]+@ua\.edu\.ph$/.test(e)) return "domain";
  if (emailVerified !== true) return "unverified";
  if (allowedEmails.length > 0) return allowedEmails.includes(e) ? "ok" : "not_allowed";
  if (!allowStudentEmails && e.endsWith(".student@ua.edu.ph")) return "student";
  return "ok";
}

/** "maria.santos.student@ua.edu.ph" → "Maria Santos" (when Google sends no `name`). */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0].replace(/\.student$/i, "");
  const words = local.split(/[._-]+/).filter(Boolean);
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ") || email;
}

/** Google's `name` claim (trimmed, single-spaced, capped), else a name formatted from the address. */
export function verifiedNameFrom(name: unknown, email: string): string {
  const n = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return n || nameFromEmail(email);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Whether a code can be delivered at all: production needs SMTP or Resend; development falls back to the console. */
export function canDeliverAccessCode(): boolean {
  const cfg = exportVerifyEnv();
  return Boolean(cfg.smtp || cfg.resendApiKey) || !cfg.isProduction;
}

/**
 * Email the access code, through SMTP (SMTP_USER + SMTP_PASS, e.g. a Gmail app password) when set, else
 * Resend. With neither outside production, the code is printed to the server console so the flow can be
 * tested locally; in production that is "unavailable" and the caller fails closed.
 */
export async function sendAccessCodeEmail(to: string, name: string, code: string): Promise<"sent" | "logged" | "unavailable"> {
  const cfg = exportVerifyEnv();
  const pretty = `${code.slice(0, 4)}-${code.slice(4)}`;
  if (!cfg.smtp && !cfg.resendApiKey) {
    if (cfg.isProduction) return "unavailable";
    // Development only: never reached in production.
    console.info(`[export-verify] Access code for ${to}: ${pretty} (no SMTP or Resend configured, so it was not emailed)`);
    return "logged";
  }
  const minutes = Math.round(ACCESS_CODE_TTL_MS / 60_000);
  const message = {
    from: cfg.emailFrom,
    subject: `AttendSure export access code: ${pretty}`,
    text:
      `Hi ${name},\n\nYour one-time AttendSure export access code is ${pretty}.\n` +
      `It expires in ${minutes} minutes and works for a single PDF export.\n\n` +
      `If you didn't ask to export attendance records, ignore this email; no export happens without the code.`,
    html:
      `<p>Hi ${escapeHtml(name)},</p>` +
      `<p>Your one-time AttendSure export access code is:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:4px;font-family:monospace">${pretty}</p>` +
      `<p>It expires in ${minutes} minutes and works for a single PDF export.</p>` +
      `<p style="color:#4b6362">If you didn't ask to export attendance records, ignore this email; no export happens without the code.</p>`,
  };
  try {
    if (cfg.smtp) {
      const { createTransport } = await import("nodemailer");
      const transport = createTransport({
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.port === 465,
        auth: { user: cfg.smtp.user, pass: cfg.smtp.pass },
      });
      await transport.sendMail({ ...message, to });
      return "sent";
    }
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...message, to: [to] }),
      cache: "no-store",
    });
    if (!res.ok) {
      // Resend's reason (e.g. "You can only send testing emails to your own email address") explains most failures.
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      log.error("export_code_email_failed", { status: res.status, detail });
      return "unavailable";
    }
    return "sent";
  } catch (err) {
    log.error("export_code_email_failed", { message: err instanceof Error ? err.message.slice(0, 200) : "unknown" });
    return "unavailable";
  }
}
