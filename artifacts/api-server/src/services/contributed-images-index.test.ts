import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ContributedPinImage, PinRepository, IUserPinRepository } from "@workspace/pin-repository";

const queue = vi.hoisted(() => ({ queuePublishedPicture: vi.fn() }));
vi.mock("./pictureIndex/queue", () => queue);
vi.mock("./watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => b }));

import { publishContributedImage } from "./contributed-images";

const image = { id: "img-1", pinId: "pin-uuid", pinhuntId: "PHUK-00000001", status: "pending", storagePath: "u/a.jpg", uploadedBy: "u" } as unknown as ContributedPinImage;
const client = () => ({
  storage: {
    from: () => ({
      download: async () => ({ data: new Blob([new Uint8Array([1])]), error: null }),
      upload: async () => ({ error: null }),
      getPublicUrl: () => ({ data: { publicUrl: "https://cdn.test/pin-catalogue/pin-uuid/contributed-img-1.jpg" } }),
      remove: async () => ({ error: null }),
    }),
  },
  from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
}) as unknown as SupabaseClient;
const repos = () => ({
  pinRepo: { getPinByPinhuntId: async () => ({ id: "pin-uuid", imageUrl: null }), updatePin: vi.fn(async () => ({})) } as unknown as PinRepository,
  userRepo: { markContributedImageReviewed: async (id: string) => ({ ...image, id, status: "approved" }) } as unknown as IUserPinRepository,
});

beforeEach(() => queue.queuePublishedPicture.mockReset());

describe("publishing a contributed photo", () => {
  it("queues exactly one index job for the pin's new photo", async () => {
    await publishContributedImage(image, "admin", { serviceClient: client(), ...repos() });
    expect(queue.queuePublishedPicture).toHaveBeenCalledTimes(1);
    expect(queue.queuePublishedPicture).toHaveBeenCalledWith({
      pin_image_id: "img-1", pin_id: "pin-uuid", image_url: "https://cdn.test/pin-catalogue/pin-uuid/contributed-img-1.jpg",
    });
  });

  it("doesn't queue when the publish itself fails", async () => {
    const r = repos();
    (r.pinRepo.updatePin as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("db"));
    await expect(publishContributedImage(image, "admin", { serviceClient: client(), ...r })).rejects.toThrow();
    expect(queue.queuePublishedPicture).not.toHaveBeenCalled();
  });
});
