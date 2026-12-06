import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { AuthError } from "@/lib/auth/session";
import { CryptoConfigError } from "@/lib/crypto/tdes";
import { log } from "@/lib/logger";

export type ApiSuccess<T> = { ok: true; data: T };
export type ApiFailure = { ok: false; error: { code: string; message: string; fields?: Record<string, string[]> } };

export function ok<T>(data: T, status = 200, headers?: HeadersInit) {
  return NextResponse.json<ApiSuccess<T>>({ ok: true, data }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function fail(status: number, code: string, message: string, fields?: Record<string, string[]>) {
  return NextResponse.json<ApiFailure>(
    { ok: false, error: { code, message, ...(fields ? { fields } : {}) } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** Wrap a handler with uniform, non-leaky error handling. */
export function handle<A extends unknown[]>(name: string, fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof AuthError) return fail(err.status, err.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN", err.message);
      if (err instanceof ZodError) {
        return fail(422, "VALIDATION_ERROR", "Please check the highlighted fields.", err.flatten().fieldErrors as Record<string, string[]>);
      }
      if (err instanceof SyntaxError) return fail(400, "BAD_REQUEST", "Malformed request body.");
      if (err instanceof CryptoConfigError) {
        log.error("crypto_config_error", { route: name, message: err.message });
        return fail(503, "SERVICE_MISCONFIGURED", "The service is temporarily unavailable.");
      }
      log.error("unhandled_error", {
        route: name,
        error: err instanceof Error ? err.name : "unknown",
        // Message + top stack frames make failures diagnosable; never includes request bodies.
        message: err instanceof Error ? err.message.slice(0, 300) : undefined,
        stack: err instanceof Error ? err.stack?.split(/\r?\n/).slice(1, 4).map((l) => l.trim()).join(" | ") : undefined,
      });
      return fail(500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
    }
  };
}

/**
 * The caller's IP for per-IP rate limits. Prefers headers the hosting platform sets itself (Vercel writes
 * x-vercel-forwarded-for and x-real-ip and overwrites any client-sent copy), and only then the first
 * X-Forwarded-For hop, which a client can forge when the app runs without a trusted proxy in front.
 */
export function clientIp(req: Request): string {
  const h = req.headers;
  const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
  return first(h.get("x-vercel-forwarded-for")) ?? first(h.get("x-real-ip")) ?? first(h.get("x-forwarded-for")) ?? "unknown";
}
