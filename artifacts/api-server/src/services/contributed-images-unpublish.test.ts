import { describe, expect, it, vi } from "vitest";

// Unpublishing a contributed photo (board scan "Unpublish"): the photo comes
// off its pin only while it is still the one showing, and the record and
// public copy are deleted.

import { unpublishContributedImage } from "./contributed-images";

const image = { id: "img-1", pinId: "pin-uuid-1", pinhuntId: "PHUK-1" };
const OURS = "https://supabase.test/storage/v1/object/public/pin-catalogue/pin-uuid-1/contributed-img-1.jpg";

function deps(currentUrl: string | null) {
  const removed: string[][] = [];
  const deleted: Array<[string, unknown]> = [];
  const setPinImageIfCurrent = vi.fn(async () => true);
  return {
    removed, deleted, setPinImageIfCurrent,
    deps: {
      serviceClient: {
        storage: { from: (b: string) => ({ remove: async (paths: string[]) => { removed.push([b, ...paths]); return { error: null }; } }) },
        from: (t: string) => ({ delete: () => ({ eq: async (_k: string, v: unknown) => { deleted.push([t, v]); return { error: null }; } }) }),
      } as never,
      pinRepo: {
        getPinByPinhuntId: async () => ({ pinhuntId: "PHUK-1", imageUrl: currentUrl ?? undefined }),
        setPinImageIfCurrent,
      } as never,
    },
  };
}

describe("unpublishContributedImage", () => {
  it("clears the pin's photo, deletes the record and the public copy", async () => {
    const d = deps(OURS);
    expect(await unpublishContributedImage(image, d.deps)).toEqual({ clearedPinPhoto: true });
    expect(d.setPinImageIfCurrent).toHaveBeenCalledWith("PHUK-1", null, OURS);
    expect(d.deleted).toEqual([["pin_images", "img-1"]]);
    expect(d.removed).toEqual([
      ["pin-catalogue", "pin-uuid-1/contributed-img-1.jpg"],
      // and its small copies (#40)
      ["pin-catalogue", "thumbs/256/pin-uuid-1/contributed-img-1.jpg", "thumbs/512/pin-uuid-1/contributed-img-1.jpg"],
    ]);
  });

  it("leaves a pin alone whose photo changed since", async () => {
    const d = deps("https://cdn.test/other.jpg");
    expect(await unpublishContributedImage(image, d.deps)).toEqual({ clearedPinPhoto: false });
    expect(d.setPinImageIfCurrent).not.toHaveBeenCalled();
    expect(d.deleted).toEqual([["pin_images", "img-1"]]);
  });
});
