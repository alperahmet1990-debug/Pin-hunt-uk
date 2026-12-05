import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { isTransientError, withRetry } from "./retry";
import { BUCKET, cleanItem } from "./pipeline";
import { createFakeDb } from "./fakeDb.test-helper";

const noWait = { sleep: async () => {} };

describe("temporary errors", () => {
  it("recognises the pool, timeout and gateway errors seen in staging, and not real failures", () => {
    for (const m of ["Too many connections issued to the database", "fetch failed", "canceling statement due to statement timeout",
      "TimeoutError: The operation was aborted due to timeout", "502 Bad Gateway", "socket hang up", "ECONNRESET"]) {
      expect(isTransientError(new Error(m))).toBe(true);
    }
    for (const m of ["duplicate key value violates unique constraint", "Object not found", "new row violates row-level security policy"]) {
      expect(isTransientError(new Error(m))).toBe(false);
    }
  });

  it("retries a temporary error up to 3 times, and throws a permanent one at once", async () => {
    let n = 0;
    expect(await withRetry(async () => { if (++n < 3) throw new Error("Too many connections"); return "ok"; }, noWait)).toBe("ok");
    expect(n).toBe(3);
    let m = 0;
    await expect(withRetry(async () => { m++; throw new Error("Too many connections"); }, noWait)).rejects.toThrow(/Too many/);
    expect(m).toBe(4);
    let k = 0;
    await expect(withRetry(async () => { k++; throw new Error("Object not found"); }, noWait)).rejects.toThrow(/not found/);
    expect(k).toBe(1);
  });
});

describe("clean-up under a busy Storage pool", () => {
  it("retries the reads and writes, and calls Pixian only once", async () => {
    const fake = createFakeDb({
      bulk_image_items: [{ id: "a", batch_id: "B", status: "confirmed", original_path: "B/a/original.jpg", cleaned_path: null, pixian_calls: 0 }],
    });
    const bytes = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#888" } }).jpeg().toBuffer();
    await fake.db.storage.from(BUCKET).upload("B/a/original.jpg", bytes);
    // The first download and the first upload hit the connection limit.
    const storage = fake.db.storage;
    let downloads = 0;
    let uploads = 0;
    const flaky = {
      from: (bucket: string) => {
        const real = storage.from(bucket);
        return {
          ...real,
          download: async (p: string) => (++downloads === 1 ? { data: null, error: { message: "Too many connections issued to the database" } } : real.download(p)),
          upload: async (p: string, b: Buffer) => (++uploads === 1 ? { data: null, error: { message: "Too many connections issued to the database" } } : real.upload(p, b)),
        };
      },
    };
    const db = { ...fake.db, storage: flaky } as unknown as typeof fake.db;
    const clean = vi.fn(async (b: Buffer) => b);
    const row = fake.tables.bulk_image_items[0];
    expect(await cleanItem({ ...(row as Record<string, unknown>) } as never, { db, match: vi.fn(), clean, retry: noWait })).toBe("cleaned");
    expect(clean).toHaveBeenCalledTimes(1);
    expect(row).toMatchObject({ status: "cleaned", pixian_calls: 1 });
  });
});
