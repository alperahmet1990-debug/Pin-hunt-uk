import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { PinRepository } from "@workspace/pin-repository";
import { BUCKET } from "./pipeline";
import { createFakeDb } from "./fakeDb.test-helper";
import { executePublishCli, parsePublishArgs, PublishUsageError } from "./publishCli";

vi.mock("../watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => b }));

const ADMIN = "fcbcf74e-4ff6-4dba-b11a-373ee8e4bfb9";
const photo = async () => sharp({ create: { width: 40, height: 40, channels: 3, background: "#0a0" } }).jpeg().toBuffer();

async function setup(extraBatch: Record<string, unknown> = {}) {
  const fake = createFakeDb({
    profiles: [{ id: ADMIN, is_admin: true }, { id: "00000000-0000-4000-8000-000000000001", is_admin: false }],
    bulk_image_batches: [
      { id: "B1", title: "Dream499 · promoted from staging 2026-12-04 (3)", permission_public_display: true, permission_recorded_at: "2026-12-04T00:00:00Z", created_at: "1", ...extraBatch },
      { id: "B9", title: "Someone's own upload", permission_public_display: true, permission_recorded_at: "2026-12-01T00:00:00Z", created_at: "0" },
    ],
    bulk_image_items: [
      // Confirmed: cleaned, then published.
      { id: "a", batch_id: "B1", status: "confirmed", matched_pinhunt_id: "PHUK-A", original_path: "B1/a.jpg", cleaned_path: null, pixian_calls: 0, created_at: "1" },
      // Its pin already has a photo: cleaned, never published.
      { id: "b", batch_id: "B1", status: "confirmed", matched_pinhunt_id: "PHUK-B", original_path: "B1/b.jpg", cleaned_path: null, pixian_calls: 0, created_at: "2" },
      // Still a suggestion: left alone.
      { id: "c", batch_id: "B1", status: "suggested", matched_pinhunt_id: "PHUK-C", original_path: "B1/c.jpg", cleaned_path: null, pixian_calls: 0, created_at: "3" },
      // Another batch that isn't promoted: untouched by default.
      { id: "z", batch_id: "B9", status: "confirmed", matched_pinhunt_id: "PHUK-Z", original_path: "B9/z.jpg", cleaned_path: null, pixian_calls: 0, created_at: "0" },
    ],
    pins: [
      { id: "uuid-a", pinhunt_id: "PHUK-A", image_url: null },
      { id: "uuid-b", pinhunt_id: "PHUK-B", image_url: "https://cdn.test/existing.jpg" },
      { id: "uuid-c", pinhunt_id: "PHUK-C", image_url: null },
      { id: "uuid-z", pinhunt_id: "PHUK-Z", image_url: null },
    ],
    pin_images: [],
    seller_photos: [],
  });
  for (const p of ["B1/a.jpg", "B1/b.jpg", "B1/c.jpg", "B9/z.jpg"]) await fake.db.storage.from(BUCKET).upload(p, await photo());
  const pinRepo = { updatePin: vi.fn(async () => ({})) } as unknown as PinRepository;
  const clean = vi.fn(async (b: Buffer) => b);
  const lines: string[] = [];
  return { fake, pinRepo, clean, lines, print: (l: string) => lines.push(l) };
}

// BULK_MIN_PIN_PX off: the photos here are tiny generated images (the size gate has its own tests).
const env = { PIXIAN_API_ID: "id", PIXIAN_API_SECRET: "secret", BULK_MIN_PIN_PX: "0" };
const status = (fake: ReturnType<typeof createFakeDb>) => Object.fromEntries(fake.tables.bulk_image_items.map((i) => [i.id, i.status]));

describe("parsePublishArgs", () => {
  it("needs an admin id with --apply and checks ids", () => {
    expect(() => parsePublishArgs(["--apply"])).toThrow(PublishUsageError);
    expect(() => parsePublishArgs(["--batch", "not-an-id"])).toThrow("Not an id");
    expect(() => parsePublishArgs(["--frobnicate"])).toThrow("Unknown flag");
    expect(parsePublishArgs(["--production", "ref", "--apply", "--published-by", ADMIN, "--no-clean"]))
      .toMatchObject({ production: "ref", apply: true, publishedBy: ADMIN, noClean: true, batchIds: [] });
  });
});

describe("executePublishCli", () => {
  it("dry run: plans the promoted batches only, writes nothing and calls no Pixian", async () => {
    const s = await setup();
    const code = await executePublishCli(parsePublishArgs([]), { db: s.fake.db, pinRepo: s.pinRepo, env, print: s.print, clean: s.clean });
    expect(code).toBe(0);
    expect(s.clean).not.toHaveBeenCalled();
    expect(status(s.fake)).toEqual({ a: "confirmed", b: "confirmed", c: "suggested", z: "confirmed" });
    expect(s.lines.join("\n")).toContain("Dream499 · promoted from staging 2026-12-04 (3): 2 to clean (Pixian), 2 to publish (0 with a seller credit, 1 skipped: pin already has a photo)");
    expect(s.lines.join("\n")).not.toContain("Someone's own upload");
  });

  it("apply: cleans and publishes, never replaces an existing photo, never touches suggestions or other batches", async () => {
    const s = await setup();
    const code = await executePublishCli(parsePublishArgs(["--apply", "--published-by", ADMIN]), { db: s.fake.db, pinRepo: s.pinRepo, env, print: s.print, clean: s.clean });
    expect(code).toBe(0);
    expect(s.clean).toHaveBeenCalledTimes(2);
    expect(status(s.fake)).toEqual({ a: "published", b: "cleaned", c: "suggested", z: "confirmed" });
    expect(s.pinRepo.updatePin).toHaveBeenCalledTimes(1);
    expect(s.pinRepo.updatePin).toHaveBeenCalledWith("PHUK-A", expect.objectContaining({ needsFrontImage: false }));
    expect(s.fake.tables.pin_images).toHaveLength(1);
    expect(s.fake.tables.bulk_image_items.find((i) => i.id === "a")).toMatchObject({ published_by: ADMIN });
    expect(s.lines.at(-1)).toBe("Cleaned 2, published 1, left alone (pin already has a photo) 1, failed 0, still waiting to be cleaned 0.");
  });

  it("refuses a non-admin, missing Pixian keys, and Pixian test mode in production, before writing", async () => {
    for (const [args, e, msg] of [
      [["--apply", "--published-by", "00000000-0000-4000-8000-000000000001"], env, "must be an admin"],
      [["--apply", "--published-by", ADMIN], {}, "PIXIAN_API_ID"],
      [["--production", "ref", "--apply", "--published-by", ADMIN], { ...env, PIXIAN_TEST_MODE: "true" }, "test watermark"],
    ] as const) {
      const s = await setup();
      const code = await executePublishCli(parsePublishArgs([...args]), { db: s.fake.db, pinRepo: s.pinRepo, env: e, print: s.print, clean: s.clean });
      expect(code).toBe(1);
      expect(s.lines.join("\n")).toContain(msg);
      expect(s.clean).not.toHaveBeenCalled();
      expect(status(s.fake)).toEqual({ a: "confirmed", b: "confirmed", c: "suggested", z: "confirmed" });
    }
  });

  it("publishes nothing from a batch without public display permission", async () => {
    const s = await setup({ permission_public_display: false });
    await executePublishCli(parsePublishArgs(["--apply", "--published-by", ADMIN]), { db: s.fake.db, pinRepo: s.pinRepo, env, print: s.print, clean: s.clean });
    expect(s.clean).not.toHaveBeenCalled();
    expect(s.pinRepo.updatePin).not.toHaveBeenCalled();
  });

  it("--no-clean publishes only photos already cleaned", async () => {
    const s = await setup();
    s.fake.tables.bulk_image_items[0].status = "cleaned";
    s.fake.tables.bulk_image_items[0].cleaned_path = "B1/a.jpg";
    await executePublishCli(parsePublishArgs(["--apply", "--published-by", ADMIN, "--no-clean"]), { db: s.fake.db, pinRepo: s.pinRepo, env: {}, print: s.print, clean: s.clean });
    expect(s.clean).not.toHaveBeenCalled();
    expect(status(s.fake)).toMatchObject({ a: "published", b: "confirmed" });
  });
});
