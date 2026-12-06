/**
 * Keyed digests and opaque tokens. Server-only.
 *
 * - Student ID lookup digest: HMAC-SHA256(STUDENT_ID_LOOKUP_KEY, "sid:v1:" + normalizedId)
 *   Separate secret from encryption; resists dictionary attacks on predictable IDs.
 * - QR tokens: derived as HMAC-SHA256(QR_TOKEN_SECRET, "qr:v1:" + credentialId) where the
 *   credential id is a fresh random UUID. Only SHA-256(token) is stored in the DB; the server
 *   can re-derive the token to display it to the rightful participant, but a DB leak alone
 *   cannot produce valid tokens.
 * - Participant access tokens: 32 random bytes, only SHA-256 stored.
 * - Sealed search terms: AES-256-GCM (key derived from STUDENT_ID_LOOKUP_KEY) so an admin's
 *   student-ID search can ride in a URL without the ID itself landing in history or logs.
 */
import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { CryptoConfigError } from "./tdes";
import { isReliablyScannable } from "./qr-check";

function secret(name: string): Buffer {
  const raw = process.env[name];
  if (!raw) throw new CryptoConfigError(`Missing required secret ${name}`);
  const buf = Buffer.from(raw, "base64");
  if (buf.length < 32) throw new CryptoConfigError(`Secret ${name} must be base64 of at least 32 bytes`);
  return buf;
}

export const QR_PREFIX = "SA1.";

export function studentIdDigest(normalizedStudentId: string): string {
  return createHmac("sha256", secret("STUDENT_ID_LOOKUP_KEY"))
    .update(`sid:v1:${normalizedStudentId}`)
    .digest("hex");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function deriveQrToken(credentialId: string): string {
  const mac = createHmac("sha256", secret("QR_TOKEN_SECRET")).update(`qr:v1:${credentialId}`).digest("base64url");
  return QR_PREFIX + mac;
}

/**
 * A fresh credential whose QR is proven to decode (see qr-check.ts). Ids are random, so
 * re-rolling the rare unreadable one costs nothing and guarantees every pass scans.
 */
export function newQrCredential() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const id = randomUUID();
    const token = deriveQrToken(id);
    if (isReliablyScannable(token) || attempt === 19) return { id, token, tokenHash: sha256Hex(token) };
  }
  throw new Error("unreachable");
}

/** Accepts scanned text; returns the hash to look up or null if malformed. */
export function hashScannedToken(raw: string): string | null {
  const t = raw.trim();
  if (!/^SA1\.[A-Za-z0-9_-]{43}$/.test(t)) return null;
  return sha256Hex(t);
}

export function newAccessToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: sha256Hex(token) };
}

const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L
export function newReferenceCode(): string {
  const bytes = randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += REF_ALPHABET[bytes[i] % REF_ALPHABET.length];
  return `SA-${s.slice(0, 4)}-${s.slice(4)}`;
}

const SEARCH_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

function searchKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", secret("STUDENT_ID_LOOKUP_KEY"), "", "search:v1", 32));
}

/** Encrypts a search term into an opaque, expiring URL-safe token (fresh IV, so equal terms never repeat). */
export function sealSearchTerm(term: string, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", searchKey(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ t: term, e: now + SEARCH_TOKEN_TTL_MS }), "utf8"), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
}

/** The term inside a sealed token; null if it was tampered with, malformed or has expired. */
export function openSearchTerm(token: string | null | undefined, now = Date.now()): string | null {
  if (!token || token.length > 512 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const buf = Buffer.from(token, "base64url");
  if (buf.length < 12 + 16 + 1) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", searchKey(), buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(-16));
    const json = Buffer.concat([decipher.update(buf.subarray(12, -16)), decipher.final()]).toString("utf8");
    const { t, e } = JSON.parse(json) as { t?: unknown; e?: unknown };
    return typeof t === "string" && typeof e === "number" && e > now ? t : null;
  } catch {
    return null;
  }
}
