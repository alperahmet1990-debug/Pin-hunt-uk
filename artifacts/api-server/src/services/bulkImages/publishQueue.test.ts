import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { PinRepository } from "@workspace/pin-repository";
import { BUCKET } from "./pipeline";
import { publishProgress, publishRun, startPublishAll } from "./publishQueue";
import { createFakeDb } from "./fakeDb.test-helper";

vi.mock("../watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => b }));

const permitted = { id: "B", permission_public_display: true, permission_recorded_at: "2026-11-12T00:00:00Z" };
const photo = () => sharp({ create: { width: 20, height: 20, channels: 3, background: "#999" } }).jpeg().toBuffer();

describe("Publish all on the server", () => {
  it("publishes every cleaned photo one at a time, retries a busy Storage pool, and leaves pins with a photo for a decision", async () => {
    const items = ["a", "b", "c"].map((id, i) => ({
      id, batch_id: "B", status: "cleaned", matched_pinhunt_id: `PHUK-0000000${i + 1}`,
      cleaned_path: `B/${id}/cleaned-1.jpg`, cleaned_sha256: `sha-${id}`, created_at: String(i),
    }));
    const fake = createFakeDb({
      bulk_image_items: items.map((x) => ({ ...x })),
      pins: [
        { id: "u1", pinhunt_id: "PHUK-00000001", image_url: null },
        { id: "u2", pinhunt_id: "PHUK-00000002", image_url: "https://cdn.test/already.jpg" },
        { id: "u3", pinhunt_id: "PHUK-00000003", image_url: null },
      ],
      pin_images: [],
    });
    for (const x of items) await fake.db.storage.from(BUCKET).upload(x.cleaned_path, await photo());
    // The first public upload hits "Too many connections".
    const storage = fake.db.storage;
    let uploads = 0;
    const db = {
      ...fake.db,
      storage: {
        from: (bucket: string) => {
          const real = storage.from(bucket);
          return bucket === "pin-catalogue"
            ? { ...real, upload: async (p: string, b: Buffer) => (++uploads === 1 ? { data: null, error: { message: "Too many connections issued to the database" } } : real.upload(p, b)) }
            : real;
        },
      },
    } as unknown as typeof fake.db;
    const pinRepo = { updatePin: vi.fn(async () => ({})) } as unknown as PinRepository;

    const first = startPublishAll(permitted, "admin", { db, pinRepo, retry: { sleep: async () => {} } });
    expect(first.running).toBe(true);
    // A second click while it runs doesn't start another run.
    expect(startPublishAll(permitted, "admin", { db, pinRepo })).toBe(first);
    await publishRun("B");

    expect(publishProgress("B")).toMatchObject({ running: false, total: 3, published: 2, needsReplaceDecision: 1, failed: 0 });
    const rows = fake.tables.bulk_image_items;
    expect(rows.map((r) => r.status)).toEqual(["published", "cleaned", "published"]);
    expect(pinRepo.updatePin).toHaveBeenCalledTimes(2);
  });

  it("refuses the whole batch without public display permission", async () => {
    const fake = createFakeDb({
      bulk_image_items: [{ id: "a", batch_id: "C", status: "cleaned", matched_pinhunt_id: "PHUK-00000001", cleaned_path: "C/a/c.jpg", cleaned_sha256: "x" }],
      pins: [{ id: "u1", pinhunt_id: "PHUK-00000001", image_url: null }], pin_images: [],
    });
    startPublishAll({ ...permitted, id: "C", permission_public_display: false }, "admin", { db: fake.db, pinRepo: {} as PinRepository });
    await publishRun("C");
    expect(publishProgress("C")).toMatchObject({ running: false, published: 0 });
    expect(publishProgress("C")!.lastError).toMatch(/permission for public display/);
    expect(fake.tables.bulk_image_items[0].status).toBe("cleaned");
  });
});
