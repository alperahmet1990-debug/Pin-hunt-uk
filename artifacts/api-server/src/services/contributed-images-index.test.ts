import { beforeEach, describe, expect, it, vi } from "vitest";

// #945: approving a contributed photo queues one picture-index job for that
// pin, and a broken index never fails the approval.

// The real queue, with Google and the database faked.
const saved: unknown[] = [];
let embedFails = false;
vi.mock("./pictureIndex/vertex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pictureIndex/vertex")>()),
  pictureIndexConfigured: () => true,
  embedImage: async () => { if (embedFails) throw new Error("Vertex down"); return [0.5, 0.5]; },
}));
vi.mock("./pictureIndex/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pictureIndex/store")>()),
  saveEmbedding: async (ref: unknown, embedding: unknown) => { saved.push({ ref, embedding }); },
}));
vi.mock("./boardScan/references", () => ({ downloadPicture: async () => Buffer.from("jpeg") }));
vi.mock("./watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => b }));

import { resetIndexerForTests } from "./pictureIndex/indexer";
import { publishedPhotoQueueIdle } from "./pictureIndex/queue";
import { publishContributedImage } from "./contributed-images";

const PUBLIC_URL = "https://supabase.test/storage/v1/object/public/pin-catalogue/contributed/PHUK-1/img-1.jpg";

function deps() {
  const bucket = {
    download: async () => ({ data: new Blob([Buffer.from("jpeg")]), error: null }),
    upload: async () => ({ error: null }),
    getPublicUrl: () => ({ data: { publicUrl: PUBLIC_URL } }),
    remove: async () => ({ error: null }),
  };
  return {
    serviceClient: {
      storage: { from: () => bucket },
      from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
    } as never,
    pinRepo: {
      getPinByPinhuntId: async () => ({ id: "pin-uuid-1", pinhuntId: "PHUK-1", imageUrl: null }),
      updatePin: vi.fn(async () => ({})),
    } as never,
    userRepo: {
      markContributedImageReviewed: async (id: string) => ({ ...(image as Record<string, unknown>), id, status: "approved" }),
    } as never,
  };
}

const image = {
  id: "img-1", pinId: "pin-uuid-1", pinhuntId: "PHUK-1", status: "pending",
  storagePath: "user-1/img-1.jpg", rawStoragePath: null, uploadedBy: "user-1",
} as never;

beforeEach(() => { saved.length = 0; embedFails = false; resetIndexerForTests(); vi.spyOn(console, "warn").mockImplementation(() => {}); });

describe("approving a contributed photo and the picture index (#945)", () => {
  it("queues one index job for the pin's new photo", async () => {
    const result = await publishContributedImage(image, "admin-1", deps());
    expect(result.publicUrl).toBe(PUBLIC_URL);
    await publishedPhotoQueueIdle();
    expect(saved).toEqual([{ ref: { pin_image_id: "img-1", pin_id: "pin-uuid-1", image_url: PUBLIC_URL }, embedding: [0.5, 0.5] }]);
  });

  it("still approves when the picture index fails", async () => {
    embedFails = true;
    const d = deps();
    const result = await publishContributedImage(image, "admin-1", d);
    expect(result.status).toBe("approved");
    await publishedPhotoQueueIdle();
    expect(saved).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith("[picture-index] new photo not indexed:", "Vertex down");
    expect((d.pinRepo as unknown as { updatePin: ReturnType<typeof vi.fn> }).updatePin).toHaveBeenCalledOnce();
  });
});
