import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PIN_COUNT_CHUNK, supabaseAdminAlertStore } from "./adminAlerts";

// #930: pinCounts in the Supabase store: chunked, and a failed count throws.
function fakeDb(fail = false) {
  const calls: string[][] = [];
  const query = () => {
    let ids: string[] = [];
    let matchedOnly = false;
    const q = {
      select: () => q,
      in: (_c: string, v: string[]) => { ids = v; calls.push(v); return q; },
      neq: () => q,
      eq: () => { matchedOnly = true; return q; },
      then: (ok: (r: unknown) => unknown) => Promise.resolve(
        fail ? { data: null, count: null, error: { message: "timeout" } } : { data: null, count: ids.length * (matchedOnly ? 1 : 2), error: null },
      ).then(ok),
    };
    return q;
  };
  return { db: { from: query } as unknown as SupabaseClient, calls };
}

describe("supabaseAdminAlertStore.pinCounts", () => {
  it("adds up counts across chunks of board ids", async () => {
    const { db, calls } = fakeDb();
    const ids = Array.from({ length: PIN_COUNT_CHUNK * 2 + 5 }, (_, i) => `b${i}`);
    expect(await supabaseAdminAlertStore(db).pinCounts(ids)).toEqual({ found: ids.length * 2, matched: ids.length });
    expect(Math.max(...calls.map((c) => c.length))).toBe(PIN_COUNT_CHUNK);
  });

  it("a failed count throws instead of reporting 0 pins", async () => {
    const { db } = fakeDb(true);
    await expect(supabaseAdminAlertStore(db).pinCounts(["b1"])).rejects.toThrow(/count board pins/);
  });
});
