import { describe, expect, it, vi } from "vitest";
import type { PinRepository } from "@workspace/pin-repository";
import { createFakeDb } from "./fakeDb.test-helper";
import { BUCKET } from "./pipeline";
import { executeRecropCli, parseRecropArgs, readRecropManifest, RecropUsageError } from "./recrop";

vi.mock("../watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => Buffer.concat([b, Buffer.from("WM")]) }));

const url = (pin: string, item: string, suffix = "") => `https://cdn.test/storage/v1/object/public/pin-catalogue/${pin}/bulk-${item}${suffix}.jpg`;

function setup() {
  const fake = createFakeDb({
    bulk_image_items: [
      { id: "a", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-A", cleaned_path: "B1/a/cleaned-1.jpg" },
      { id: "b", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-B", cleaned_path: "B1/b/cleaned-1.jpg" },
      { id: "c", batch_id: "B1", status: "cleaned", matched_pinhunt_id: "PHUK-C", cleaned_path: "B1/c/cleaned-1.jpg" },
      { id: "d", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-D", cleaned_path: "B1/d/cleaned-crop.jpg" },
    ],
    pins: [
      { id: "pa", pinhunt_id: "PHUK-A", image_url: url("pa", "a") },
      // Someone replaced this pin's photo since: left alone.
      { id: "pb", pinhunt_id: "PHUK-B", image_url: "https://cdn.test/other.jpg" },
      { id: "pc", pinhunt_id: "PHUK-C", image_url: null },
      { id: "pd", pinhunt_id: "PHUK-D", image_url: url("pd", "d", "-crop") },
    ],
    pin_images: [
      { id: "ia", pin_id: "pa", source: "pinhunt_bulk_upload", source_record_id: "a", image_url: url("pa", "a"), content_hash: "old" },
    ],
  });
  const files: Record<string, Buffer> = {
    "recrop.json": Buffer.from(JSON.stringify(["a", "b", "c", "d", "zz"].map((id) => ({ itemId: id, file: `${id}.jpg` })))),
    "a.jpg": Buffer.from("new-a"),
  };
  const pinRepo = { updatePin: vi.fn(async () => ({})) } as unknown as PinRepository;
  const lines: string[] = [];
  const deps = { db: fake.db as never, pinRepo, readFile: async (n: string) => files[n], print: (l: string) => lines.push(l) };
  return { fake, pinRepo, lines, deps };
}

describe("parseRecropArgs / readRecropManifest", () => {
  it("needs a folder and refuses unknown flags or paths outside the folder", () => {
    expect(() => parseRecropArgs([])).toThrow(RecropUsageError);
    expect(() => parseRecropArgs(["--dir", "x", "--nope"])).toThrow("Unknown flag");
    expect(parseRecropArgs(["--production", "ref", "--dir", "x", "--apply"])).toEqual({ production: "ref", dir: "x", apply: true });
    expect(() => readRecropManifest(JSON.stringify([{ itemId: "a", file: "../a.jpg" }]))).toThrow(RecropUsageError);
  });
});

describe("executeRecropCli", () => {
  it("dry run: counts each case and writes nothing", async () => {
    const { fake, pinRepo, lines, deps } = setup();
    expect(await executeRecropCli({ dir: "x", apply: false }, deps)).toBe(0);
    expect(lines[0]).toContain('"ready":1');
    expect(lines[0]).toContain('"pin_photo_changed":1');
    expect(lines[0]).toContain('"not_published":1');
    expect(lines[0]).toContain('"already_recropped":1');
    expect(lines[0]).toContain('"not_found":1');
    expect(pinRepo.updatePin).not.toHaveBeenCalled();
    expect(fake.tables.pin_images[0].image_url).toBe(url("pa", "a"));
  });

  it("apply: new private and public files, the photo record and pin move to the new address", async () => {
    const { fake, pinRepo, deps } = setup();
    expect(await executeRecropCli({ dir: "x", apply: true }, deps)).toBe(0);
    const newUrl = url("pa", "a", "-crop");
    expect(pinRepo.updatePin).toHaveBeenCalledTimes(1);
    expect(pinRepo.updatePin).toHaveBeenCalledWith("PHUK-A", { imageUrl: newUrl, needsFrontImage: false });
    expect(fake.tables.pin_images[0]).toMatchObject({ image_url: newUrl });
    expect(fake.tables.pin_images[0].content_hash).not.toBe("old");
    expect(fake.tables.bulk_image_items[0]).toMatchObject({ cleaned_path: "B1/a/cleaned-crop.jpg", published_image_url: newUrl, status: "published" });
    const priv = await fake.db.storage.from(BUCKET).download("B1/a/cleaned-crop.jpg");
    expect(Buffer.from(await priv.data!.arrayBuffer()).toString()).toBe("new-a");
    const pub = await fake.db.storage.from("pin-catalogue").download("pa/bulk-a-crop.jpg");
    expect(Buffer.from(await pub.data!.arrayBuffer()).toString()).toBe("new-aWM");
    // The re-crop name is reused, so it keeps the short default cache (#40).
    expect(fake.uploadOpts.get("pin-catalogue/pa/bulk-a-crop.jpg")).toMatchObject({ cacheControl: "3600" });
    // The pin someone else changed is untouched.
    expect(fake.tables.pins[1].image_url).toBe("https://cdn.test/other.jpg");
  });
});
