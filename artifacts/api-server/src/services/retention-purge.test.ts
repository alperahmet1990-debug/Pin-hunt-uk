import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { retentionPurgeEnabled, runRetentionPurge, startRetentionPurge } from "./retention-purge";

const client = (rpc: (...a: unknown[]) => unknown) => ({ rpc: vi.fn(rpc) }) as unknown as SupabaseClient;

describe("retention purge (#1158–#1160)", () => {
  it("is off unless RETENTION_PURGE_ENABLED=true", () => {
    expect(retentionPurgeEnabled({})).toBe(false);
    expect(retentionPurgeEnabled({ RETENTION_PURGE_ENABLED: "1" })).toBe(false);
    expect(retentionPurgeEnabled({ RETENTION_PURGE_ENABLED: "true" })).toBe(true);
  });

  it("returns the counts from run_retention_purge", async () => {
    const db = client(async () => ({ data: { messages_cleared: 3, trades_removed: 1, reports_removed: 0, holds_removed: 2 }, error: null }));
    await expect(runRetentionPurge(db)).resolves.toEqual({
      messages_cleared: 3, trades_removed: 1, reports_removed: 0, holds_removed: 2,
      // Before 129 these are missing from the result: 0.
      scan_records_removed: 0, deletion_records_removed: 0, closed_reports_removed: 0,
    });
  });

  it("returns 130's closed-report count once applied", async () => {
    const db = client(async () => ({ data: { closed_reports_removed: 7 }, error: null }));
    await expect(runRetentionPurge(db)).resolves.toMatchObject({ closed_reports_removed: 7, messages_cleared: 0 });
  });

  it("returns 129's counts once applied (#1161)", async () => {
    const db = client(async () => ({ data: { messages_cleared: 0, trades_removed: 0, reports_removed: 0, holds_removed: 0, scan_records_removed: 40, deletion_records_removed: 2 }, error: null }));
    await expect(runRetentionPurge(db)).resolves.toMatchObject({ scan_records_removed: 40, deletion_records_removed: 2 });
    expect((db.rpc as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(["run_retention_purge"]);
  });

  it("returns null before migration 128, and throws other errors without their message", async () => {
    await expect(runRetentionPurge(client(async () => ({ data: null, error: { code: "PGRST202", message: "x" } })))).resolves.toBeNull();
    await expect(runRetentionPurge(client(async () => ({ data: null, error: { code: "42501", message: "secret detail" } }))))
      .rejects.toThrow("run_retention_purge failed (42501)");
  });

  it("does nothing when off, and runs at once and logs counts when on", async () => {
    const make = vi.fn(() => client(async () => ({ data: { messages_cleared: 2, trades_removed: 0, reports_removed: 0, holds_removed: 0 }, error: null })));
    const log = { info: vi.fn() };
    startRetentionPurge(log, 1_000_000, { SUPABASE_URL: "u", SUPABASE_SERVICE_ROLE_KEY: "k" }, make)();
    expect(make).not.toHaveBeenCalled();

    const stop = startRetentionPurge(log, 1_000_000, { RETENTION_PURGE_ENABLED: "true", SUPABASE_URL: "u", SUPABASE_SERVICE_ROLE_KEY: "k" }, make);
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith(
      { messages_cleared: 2, trades_removed: 0, reports_removed: 0, holds_removed: 0, scan_records_removed: 0, deletion_records_removed: 0, closed_reports_removed: 0 }, "Retention purge"));
    stop();
  });
});
