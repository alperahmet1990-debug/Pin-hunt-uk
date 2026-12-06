// Unit tests for the public list page opt-ins (#147, #948; migrations 103, 104).
// The Supabase client is a recording fake: nothing here reaches a database.
// That only the owner can read or change the flags is enforced in SQL
// (get_my_list_sharing, profiles_update_own); see 104's verification queries.
import { describe, expect, it } from "vitest";
import { createSupabaseUserRepository } from "@workspace/pin-repository";

type Result = { data: unknown; error: { code?: string; message: string } | null };

function fakeClient(result: Result) {
  const rpcCalls: [string, unknown][] = [];
  const updates: { table: string; values: Record<string, unknown>; eq: unknown[] }[] = [];
  const client = {
    rpc(fn: string, args?: unknown) {
      rpcCalls.push([fn, args]);
      return Promise.resolve(result);
    },
    from(table: string) {
      const entry = { table, values: {} as Record<string, unknown>, eq: [] as unknown[] };
      const builder: Record<string, unknown> = {
        update(values: Record<string, unknown>) { entry.values = values; updates.push(entry); return builder; },
        eq(...args: unknown[]) { entry.eq = args; return builder; },
        then(resolve: (r: Result) => void) { resolve(result); },
      };
      return builder;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { repo: createSupabaseUserRepository(client as any), rpcCalls, updates };
}

const ME = "00000000-0000-4000-8000-0000000000a1";

describe("getListSharing", () => {
  it("reads the caller's own flags through get_my_list_sharing, not the profiles table", async () => {
    const { repo, rpcCalls, updates } = fakeClient({ data: [{ share_iso_list: true, share_trade_list: false }], error: null });
    expect(await repo.getListSharing!(ME)).toEqual({ iso: true, trade: false });
    expect(rpcCalls).toEqual([["get_my_list_sharing", undefined]]);
    expect(updates).toHaveLength(0);
  });

  it("is null (setting hidden) when 104 isn't applied yet", async () => {
    for (const error of [
      { code: "PGRST202", message: "Could not find the function public.get_my_list_sharing without parameters" },
      { code: "42883", message: "function public.get_my_list_sharing() does not exist" },
    ]) {
      const { repo } = fakeClient({ data: null, error });
      expect(await repo.getListSharing!(ME)).toBeNull();
    }
  });

  it("is null when there is no profile row yet", async () => {
    const { repo } = fakeClient({ data: [], error: null });
    expect(await repo.getListSharing!(ME)).toBeNull();
  });

  it("throws on any other error", async () => {
    const { repo } = fakeClient({ data: null, error: { code: "42501", message: "permission denied" } });
    await expect(repo.getListSharing!(ME)).rejects.toThrow("permission denied");
  });
});

describe("setListSharing", () => {
  it("updates only the changed flag, on the caller's own row", async () => {
    const { repo, updates } = fakeClient({ data: null, error: null });
    await repo.setListSharing!(ME, { trade: true });
    expect(updates).toHaveLength(1);
    expect(updates[0].table).toBe("profiles");
    expect(updates[0].values).toMatchObject({ share_trade_list: true });
    expect(updates[0].values).not.toHaveProperty("share_iso_list");
    expect(updates[0].eq).toEqual(["id", ME]);
  });
});
