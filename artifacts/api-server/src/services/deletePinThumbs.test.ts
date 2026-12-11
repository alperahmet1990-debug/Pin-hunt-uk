import { describe, expect, it } from "vitest";
import { createSupabasePinRepository } from "@workspace/pin-repository";

// Deleting a pin removes its admin photos and their small copies (#40).
describe("deletePin storage clean-up", () => {
  it("removes the front and back photos and the front photo's 256/512 copies", async () => {
    const removed: { bucket: string; paths: string[] }[] = [];
    const client = {
      from: () => ({ delete: () => ({ eq: () => ({ select: async () => ({ data: [{ id: "uuid-1" }], error: null }) }) }) }),
      storage: { from: (bucket: string) => ({ remove: async (paths: string[]) => { removed.push({ bucket, paths }); return { data: [], error: null }; } }) },
    };
    await createSupabasePinRepository(client as never).deletePin("PHUK-1");
    expect(removed).toEqual([{
      bucket: "pin-catalogue",
      paths: ["pins/PHUK-1/front.jpg", "pins/PHUK-1/back.jpg", "thumbs/256/pins/PHUK-1/front.jpg", "thumbs/512/pins/PHUK-1/front.jpg"],
    }]);
  });
});
