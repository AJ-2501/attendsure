import { vi } from "vitest";

export type DbCall = {
  table: string;
  op: "select" | "update" | "insert";
  payload?: unknown;
  /** Column list passed to the first .select(), e.g. to check embeds like attendance_records!inner. */
  columns?: string;
  filters: [string, ...unknown[]][];
};
export type DbResult = { data?: unknown; count?: number | null; error?: { code?: string; message: string } | null };

/**
 * Minimal stand-in for the Supabase query builder: every chained call is recorded, and the query
 * resolves (awaited, or via maybeSingle/single) to whatever `resolve` returns for it.
 */
export function makeFakeDb(resolve: (call: DbCall) => DbResult) {
  const calls: DbCall[] = [];
  const from = (table: string) => {
    const call: DbCall = { table, op: "select", filters: [] };
    calls.push(call);
    const run = () => Promise.resolve({ data: null, error: null, ...resolve(call) });
    const filter = (name: string) => (...args: unknown[]) => {
      call.filters.push([name, ...args]);
      return builder;
    };
    const builder: Record<string, unknown> = {
      select: (columns?: string) => ((call.columns ??= columns), builder),
      update: (payload: unknown) => ((call.op = "update"), (call.payload = payload), builder),
      insert: (payload: unknown) => ((call.op = "insert"), (call.payload = payload), builder),
      eq: filter("eq"),
      neq: filter("neq"),
      ilike: filter("ilike"),
      is: filter("is"),
      gt: filter("gt"),
      order: filter("order"),
      limit: filter("limit"),
      range: filter("range"),
      returns: () => builder,
      maybeSingle: run,
      single: run,
      then: (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => run().then(ok, err),
    };
    return builder;
  };
  const db = { from, auth: { admin: { deleteUser: vi.fn(async () => ({ data: null, error: null })) } } };
  return { db, calls };
}
