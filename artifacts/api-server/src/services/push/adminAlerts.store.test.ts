import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PIN_COUNT_CHUNK, supabaseAdminAlertStore } from "./adminAlerts";

// #930: the Supabase store: pinCounts is chunked and a failed count throws;
// admins leaves out suspended accounts.
function fakeDb(fail = false) {
  const calls: string[][] = [];
  const filters: string[] = [];
  const query = () => {
    let ids: string[] = [];
    let matchedOnly = false;
    const q = {
      select: () => q,
      in: (_c: string, v: string[]) => { ids = v; calls.push(v); return q; },
      neq: (c: string, v: string) => { filters.push(`neq ${c} ${v}`); return q; },
      eq: (c: string, v: string) => { matchedOnly = true; filters.push(`eq ${c} ${v}`); return q; },
      then: (ok: (r: unknown) => unknown) => Promise.resolve(
        fail ? { data: null, count: null, error: { message: "timeout" } } : { data: null, count: ids.length * (matchedOnly ? 1 : 2), error: null },
      ).then(ok),
    };
    return q;
  };
  return { db: { from: query } as unknown as SupabaseClient, calls, filters };
}

describe("supabaseAdminAlertStore.pinCounts", () => {
  it("adds up counts across chunks of board ids", async () => {
    const { db, calls } = fakeDb();
    const ids = Array.from({ length: PIN_COUNT_CHUNK * 2 + 5 }, (_, i) => `b${i}`);
    expect(await supabaseAdminAlertStore(db).pinCounts(ids)).toEqual({ found: ids.length * 2, matched: ids.length });
    expect(Math.max(...calls.map((c) => c.length))).toBe(PIN_COUNT_CHUNK);
  });

  it("counts every item but excluded ones; matched means suggested", async () => {
    // board_scan_items.decision is NOT NULL DEFAULT 'undecided' and match_status
    // is pending/suggested/unmatched/failed (migration 083), so no NULLs slip
    // past the neq filter.
    const sql = readFileSync(new URL("../../../../../supabase/migrations/083_board_scans.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/decision\s+text\s+not null default 'undecided'/);
    expect(sql).toMatch(/match_status in \('pending', 'suggested', 'unmatched', 'failed'\)/);
    const { db, filters } = fakeDb();
    await supabaseAdminAlertStore(db).pinCounts(["b1"]);
    expect(filters).toEqual(["neq decision excluded", "neq decision excluded", "eq match_status suggested"]);
  });

  it("a failed count throws instead of reporting 0 pins", async () => {
    const { db } = fakeDb(true);
    await expect(supabaseAdminAlertStore(db).pinCounts(["b1"])).rejects.toThrow(/count board pins/);
  });
});

describe("supabaseAdminAlertStore.admins", () => {
  function db(suspensions: { data: unknown; error: unknown }) {
    const asked: string[] = [];
    const from = (table: string) => {
      asked.push(table);
      const result = table === "profiles"
        ? { data: [{ id: "a1", is_admin: true }, { id: "a2", is_app_creator: true }, { id: "a3", is_admin: true }], error: null }
        : suspensions;
      const q = { select: () => q, or: () => q, in: () => q, then: (ok: (r: unknown) => unknown) => Promise.resolve(result).then(ok) };
      return q;
    };
    return { db: { from } as unknown as SupabaseClient, asked };
  }

  it("leaves out suspended admins", async () => {
    const { db: d, asked } = db({ data: [{ user_id: "a3" }], error: null });
    expect(await supabaseAdminAlertStore(d).admins()).toEqual([
      { id: "a1", isAppCreator: false },
      { id: "a2", isAppCreator: true },
    ]);
    expect(asked).toEqual(["profiles", "user_suspensions"]);
  });

  it("if suspensions can't be read, nobody is listed", async () => {
    const { db: d } = db({ data: null, error: { message: "denied" } });
    await expect(supabaseAdminAlertStore(d).admins()).rejects.toThrow(/suspensions/);
  });
});
