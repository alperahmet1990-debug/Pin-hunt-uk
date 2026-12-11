import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Admin photo review: the raw original is only reachable through the
// admin-gated queue and is deleted once the photo is approved or rejected;
// approving follows the replace rule and is safe to re-run. All upstreams
// are mocked.

const PUBLIC_BASE = "https://cdn.test.invalid/storage/v1/object/public/pin-catalogue/";

const state = vi.hoisted(() => ({
  isAdmin: true,
  pinImageUrl: undefined as string | undefined,
  image: null as Record<string, unknown> | null,
  pending: [] as Array<Record<string, unknown>>,
  rawUrlCalls: [] as string[],
  updatedPins: [] as Array<{ id: string; imageUrl: string }>,
  reviewed: [] as string[],
  rawRemoved: [] as Array<{ bucket: string; paths: string[] }>,
  /** Removals of small photo copies (#40), kept apart from the files above. */
  thumbsRemoved: [] as string[][],
  rawCleared: [] as string[],
  rawRemoveError: null as { message: string } | null,
  // #916 races: another approval sets the pin's photo just before ours writes;
  // another admin's review lands just before ours is recorded.
  raceImageUrl: undefined as string | undefined,
  conflictStatus: undefined as string | undefined,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "admin-1" } }, error: null }) },
    from: () => ({
      select: () => ({ eq: (_col: string, val: string) => ({ single: async () => (
        val === "PHUK-MISSING"
          ? { data: null, error: { message: "not found" } }
          : { data: { is_admin: state.isAdmin, id: "pin-uuid" }, error: null }
      ) }) }),
      update: (values: Record<string, unknown>) => ({
        eq: async (_col: string, id: string) => {
          if (values.raw_storage_path === null) state.rawCleared.push(id);
          return { error: null };
        },
      }),
    }),
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          if (paths.every((p) => p.startsWith("thumbs/"))) { state.thumbsRemoved.push(paths); return { data: [], error: null }; }
          if (!state.rawRemoveError) state.rawRemoved.push({ bucket, paths });
          return { data: [], error: state.rawRemoveError };
        },
        download: async () => ({ data: new Blob([new Uint8Array([1, 2, 3])]), error: null }),
        upload: async () => ({ data: {}, error: null }),
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test.invalid/storage/v1/object/public/pin-catalogue/${path}` } }),
      }),
    },
  }),
}));

vi.mock("@workspace/pin-repository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/pin-repository")>()),
  createSupabasePinRepository: () => ({
    getPinByPinhuntId: async (id: string) => ({ id, pinhuntId: id, imageUrl: state.pinImageUrl }),
    updatePin: async (id: string, input: { imageUrl: string }) => {
      state.updatedPins.push({ id, imageUrl: input.imageUrl });
      state.pinImageUrl = input.imageUrl;
    },
    setPinImageIfCurrent: async (id: string, imageUrl: string | null, expected: string | null) => {
      if (state.raceImageUrl !== undefined) { state.pinImageUrl = state.raceImageUrl; state.raceImageUrl = undefined; }
      if ((state.pinImageUrl ?? null) !== expected) return false;
      state.updatedPins.push({ id, imageUrl: imageUrl as string });
      state.pinImageUrl = imageUrl ?? undefined;
      return true;
    },
  }),
  createSupabaseUserRepository: () => ({
    getPendingContributedImages: async () => state.pending,
    getPinAndPopReferences: async () => ({ "pin-uuid": { externalId: "123", imageUrl: "https://pinandpop.test.invalid/123.jpg" } }),
    getContributedImageUrl: async (path: string) => `https://signed.test.invalid/cleaned/${path}`,
    getContributedRawImageUrl: async (path: string) => {
      state.rawUrlCalls.push(path);
      return `https://signed.test.invalid/raw/${path}`;
    },
    getContributedImage: async () => state.image,
    markContributedImageReviewed: async (id: string, _by: string, input: { action: string }) => {
      if (state.conflictStatus) {
        state.image = { ...state.image, status: state.conflictStatus };
        const { PinRepositoryError } = await import("@workspace/pin-repository");
        throw new PinRepositoryError("CONFLICT", "This photo has already been reviewed.");
      }
      state.reviewed.push(id);
      return { ...state.image, status: input.action === "approve" ? "approved" : "rejected" };
    },
  }),
}));

vi.mock("../services/watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => b }));

import app from "../app";

const pendingImage = (extra: Record<string, unknown> = {}) => ({
  id: "img-1",
  pinId: "pin-uuid",
  pinhuntId: "PHUK-00000001",
  uploadedBy: "user-1",
  storagePath: "user-1/PHUK-00000001/1.jpg",
  status: "pending",
  ...extra,
});

const approve = (body: Record<string, unknown> = {}) =>
  request(app).post("/api/admin/pin-images/img-1/approve").set("Authorization", "Bearer t").send(body);

describe("admin photo review", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "https://db.test.invalid");
    vi.stubEnv("SUPABASE_ANON_KEY", "test-anon-key");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
    state.isAdmin = true;
    state.pinImageUrl = undefined;
    state.image = pendingImage();
    state.pending = [
      pendingImage({ rawStoragePath: "user-1/PHUK-00000001/1.jpg" }),
      pendingImage({ id: "img-2" }),
    ];
    state.rawUrlCalls = [];
    state.updatedPins = [];
    state.reviewed = [];
    state.rawRemoved = [];
    state.thumbsRemoved = [];
    state.rawCleared = [];
    state.rawRemoveError = null;
    state.raceImageUrl = undefined;
    state.conflictStatus = undefined;
  });

  describe("GET /api/admin/pending-pin-images", () => {
    it("refuses a signed-in collector, without signing any raw URL", async () => {
      state.isAdmin = false;
      const res = await request(app).get("/api/admin/pending-pin-images").set("Authorization", "Bearer t");
      expect(res.status).toBe(403);
      expect(state.rawUrlCalls).toEqual([]);
    });

    it("refuses an anonymous caller", async () => {
      const res = await request(app).get("/api/admin/pending-pin-images");
      expect(res.status).toBe(401);
      expect(state.rawUrlCalls).toEqual([]);
    });

    it("gives an admin raw, cleaned and Pin & Pop images side by side", async () => {
      const res = await request(app).get("/api/admin/pending-pin-images").set("Authorization", "Bearer t");
      expect(res.status).toBe(200);
      const [withRaw, withoutRaw] = res.body.images;
      expect(withRaw.rawSignedUrl).toBe("https://signed.test.invalid/raw/user-1/PHUK-00000001/1.jpg");
      expect(withRaw.signedUrl).toBe("https://signed.test.invalid/cleaned/user-1/PHUK-00000001/1.jpg");
      expect(withRaw.pinAndPop.imageUrl).toBe("https://pinandpop.test.invalid/123.jpg");
      // Rows from before migration 080 have no raw original.
      expect(withoutRaw.rawSignedUrl).toBeNull();
    });

    it("says how many other photos of the same pin are waiting (#916)", async () => {
      state.pending = [pendingImage(), pendingImage({ id: "img-2" }), pendingImage({ id: "img-3", pinId: "other-pin" })];
      const res = await request(app).get("/api/admin/pending-pin-images").set("Authorization", "Bearer t");
      expect(res.body.images.map((i: { id: string; otherPendingForPin: number }) => [i.id, i.otherPendingForPin]))
        .toEqual([["img-1", 1], ["img-2", 1], ["img-3", 0]]);
    });
  });

  describe("GET /api/admin/pins/:pinhuntId/pin-and-pop", () => {
    it("gives an admin the pin's Pin & Pop image", async () => {
      const res = await request(app).get("/api/admin/pins/PHUK-00000001/pin-and-pop").set("Authorization", "Bearer t");
      expect(res.status).toBe(200);
      expect(res.body.pinAndPop.imageUrl).toBe("https://pinandpop.test.invalid/123.jpg");
    });

    it("refuses a collector", async () => {
      state.isAdmin = false;
      const res = await request(app).get("/api/admin/pins/PHUK-00000001/pin-and-pop").set("Authorization", "Bearer t");
      expect(res.status).toBe(403);
      expect(res.body.pinAndPop).toBeUndefined();
    });

    it("refuses an anonymous caller", async () => {
      const res = await request(app).get("/api/admin/pins/PHUK-00000001/pin-and-pop");
      expect(res.status).toBe(401);
    });

    it("404s an unknown pin", async () => {
      const res = await request(app).get("/api/admin/pins/PHUK-MISSING/pin-and-pop").set("Authorization", "Bearer t");
      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/admin/pin-images/:id/approve", () => {
    it("refuses a non-admin", async () => {
      state.isAdmin = false;
      const res = await approve();
      expect(res.status).toBe(403);
      expect(state.updatedPins).toEqual([]);
    });

    it("publishes the cleaned photo to a pin with no photo", async () => {
      const res = await approve();
      expect(res.status).toBe(200);
      expect(state.updatedPins).toEqual([{ id: "PHUK-00000001", imageUrl: `${PUBLIC_BASE}pin-uuid/contributed-img-1.jpg` }]);
      expect(state.reviewed).toEqual(["img-1"]);
    });

    it("stops with 409 when a missing-photo pin has gained another photo since", async () => {
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/bulk-9.jpg`;
      const res = await approve();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("has_image");
      expect(res.body.existingImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/bulk-9.jpg`);
      expect(state.updatedPins).toEqual([]);
      expect(state.reviewed).toEqual([]);
    });

    it("replaces that photo once the admin confirms", async () => {
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/bulk-9.jpg`;
      const res = await approve({ replaceExisting: true });
      expect(res.status).toBe(200);
      expect(res.body.image.replacedImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/bulk-9.jpg`);
      expect(state.updatedPins).toHaveLength(1);
    });

    it("replaces a missing-photo pin's new photo once the admin confirms the photo they saw", async () => {
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/bulk-9.jpg`;
      const res = await approve({ replaceExisting: false, seenImageUrl: `${PUBLIC_BASE}pin-uuid/bulk-9.jpg` });
      expect(res.status).toBe(200);
      expect(res.body.image.replacedImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/bulk-9.jpg`);
      expect(state.updatedPins).toHaveLength(1);
    });

    it("still stops a missing-photo approval when the pin's photo differs from the one confirmed", async () => {
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/newer.jpg`;
      const res = await approve({ replaceExisting: false, seenImageUrl: `${PUBLIC_BASE}pin-uuid/bulk-9.jpg` });
      expect(res.status).toBe(409);
      expect(res.body.existingImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/newer.jpg`);
      expect(state.updatedPins).toEqual([]);
    });

    it("keeps the old behaviour for admin builds that don't send seenImageUrl", async () => {
      state.image = pendingImage({ proposalReason: "poor_quality" });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/old.jpg`;
      const res = await approve();
      expect(res.status).toBe(200);
      expect(state.updatedPins).toHaveLength(1);
    });

    it.each(["rejected", "approved"])("refuses to approve a row that is already %s", async (status) => {
      state.image = pendingImage({ status });
      const res = await approve({ replaceExisting: true });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("already_reviewed");
      expect(state.updatedPins).toEqual([]);
      expect(state.reviewed).toEqual([]);
    });

    it("replaces the photo the reviewer saw for a replacement proposal", async () => {
      state.image = pendingImage({ proposalReason: "poor_quality" });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/old.jpg`;
      const res = await approve({ seenImageUrl: `${PUBLIC_BASE}pin-uuid/old.jpg` });
      expect(res.status).toBe(200);
      expect(res.body.image.replacedImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/old.jpg`);
    });

    it("stops with 409 when a replacement proposal's pin changed photo after the reviewer loaded the card", async () => {
      state.image = pendingImage({ proposalReason: "wrong_pin" });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/newer.jpg`;
      const res = await approve({ seenImageUrl: `${PUBLIC_BASE}pin-uuid/old.jpg` });
      expect(res.status).toBe(409);
      expect(res.body.existingImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/newer.jpg`);
      expect(state.updatedPins).toEqual([]);
      expect(state.reviewed).toEqual([]);
    });

    it("stops with 409 when the reviewer saw no photo but the pin has one now", async () => {
      state.image = pendingImage({ proposalReason: "other" });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/newer.jpg`;
      const res = await approve({ seenImageUrl: null });
      expect(res.status).toBe(409);
      expect(state.updatedPins).toEqual([]);
    });

    it("replaces whatever is there once the admin confirms (Replace and approve)", async () => {
      state.image = pendingImage({ proposalReason: "wrong_pin" });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/newer.jpg`;
      const res = await approve({ seenImageUrl: `${PUBLIC_BASE}pin-uuid/old.jpg`, replaceExisting: true });
      expect(res.status).toBe(200);
      expect(res.body.image.replacedImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/newer.jpg`);
    });

    it("is safe to re-run after a partial failure that already set the pin's photo", async () => {
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/contributed-img-1.jpg`;
      const res = await approve();
      expect(res.status).toBe(200);
      expect(res.body.image.replacedImageUrl).toBeNull();
      expect(state.reviewed).toEqual(["img-1"]);
    });
  });

  describe("single approval (#916)", () => {
    const OURS = `${PUBLIC_BASE}pin-uuid/contributed-img-1.jpg`;
    const publicRemoved = () => state.rawRemoved.filter((r) => r.bucket === "pin-catalogue");
    const ONLY_PUBLIC_COPY = [{ bucket: "pin-catalogue", paths: ["pin-uuid/contributed-img-1.jpg"] }];
    // Taking the public copy down also takes its small copies (#40).
    const copiesRemoved = () => state.thumbsRemoved.at(-1);
    const COPIES = ["thumbs/256/pin-uuid/contributed-img-1.jpg", "thumbs/512/pin-uuid/contributed-img-1.jpg"];

    it("refuses a second approval of the same photo and leaves the live photo as it is", async () => {
      // Two admins approve at once: the other one published and recorded it first.
      state.pinImageUrl = OURS;
      state.conflictStatus = "approved";
      const res = await approve();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("already_reviewed");
      expect(state.pinImageUrl).toBe(OURS);
      expect(publicRemoved()).toEqual([]);
    });

    it("stops when another approval changed the pin's photo first, and takes its own public copy down", async () => {
      state.raceImageUrl = `${PUBLIC_BASE}pin-uuid/contributed-img-2.jpg`;
      const res = await approve();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("has_image");
      expect(res.body.existingImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/contributed-img-2.jpg`);
      expect(state.pinImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/contributed-img-2.jpg`);
      expect(state.reviewed).toEqual([]);
      expect(publicRemoved()).toEqual(ONLY_PUBLIC_COPY);
      expect(copiesRemoved()).toEqual(COPIES);
    });

    it("takes the photo back off the pin when another admin rejected it meanwhile", async () => {
      state.conflictStatus = "rejected";
      const res = await approve();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("already_reviewed");
      expect(state.pinImageUrl).toBeUndefined();
      expect(publicRemoved()).toEqual(ONLY_PUBLIC_COPY);
      expect(copiesRemoved()).toEqual(COPIES);
    });

    it("puts the earlier photo back when a rejected replacement had been published", async () => {
      state.image = pendingImage({ proposalReason: "poor_quality" });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/old.jpg`;
      state.conflictStatus = "rejected";
      const res = await approve({ seenImageUrl: `${PUBLIC_BASE}pin-uuid/old.jpg` });
      expect(res.status).toBe(409);
      expect(state.pinImageUrl).toBe(`${PUBLIC_BASE}pin-uuid/old.jpg`);
    });

    it("refuses a second rejection", async () => {
      state.conflictStatus = "rejected";
      const res = await request(app).post("/api/admin/pin-images/img-1/reject").set("Authorization", "Bearer t").send({});
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("already_reviewed");
    });
  });

  describe("raw original retention (deleted once reviewed)", () => {
    const RAW = "user-1/PHUK-00000001/1.jpg";
    const reject = () =>
      request(app).post("/api/admin/pin-images/img-1/reject").set("Authorization", "Bearer t").send({});

    it("deletes the raw original and clears its path when the photo is approved", async () => {
      state.image = pendingImage({ rawStoragePath: RAW });
      const res = await approve();
      expect(res.status).toBe(200);
      expect(state.rawRemoved).toEqual([{ bucket: "pin-contributed-raw", paths: [RAW] }]);
      expect(state.rawCleared).toEqual(["img-1"]);
    });

    it("deletes the raw original and clears its path when the photo is rejected", async () => {
      state.image = pendingImage({ rawStoragePath: RAW });
      const res = await reject();
      expect(res.status).toBe(200);
      expect(state.reviewed).toEqual(["img-1"]);
      expect(state.rawRemoved).toEqual([{ bucket: "pin-contributed-raw", paths: [RAW] }]);
      expect(state.rawCleared).toEqual(["img-1"]);
    });

    it("keeps the raw original when the publish is blocked, so the admin can still compare", async () => {
      state.image = pendingImage({ rawStoragePath: RAW });
      state.pinImageUrl = `${PUBLIC_BASE}pin-uuid/bulk-9.jpg`;
      const res = await approve();
      expect(res.status).toBe(409);
      expect(state.rawRemoved).toEqual([]);
      expect(state.rawCleared).toEqual([]);
    });

    it("still approves and rejects when deleting the raw original fails", async () => {
      state.rawRemoveError = { message: "storage down" };
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      state.image = pendingImage({ rawStoragePath: RAW });
      expect((await approve()).status).toBe(200);
      state.image = pendingImage({ rawStoragePath: RAW });
      expect((await reject()).status).toBe(200);
      expect(state.reviewed).toEqual(["img-1", "img-1"]);
      expect(state.rawCleared).toEqual([]);
      expect(spy.mock.calls.map((c) => String(c[0])).join("\n")).toContain("img-1");
      spy.mockRestore();
    });

    it("never signs or deletes a raw path outside the uploader's own folder", async () => {
      const foreign = "user-2/PHUK-00000009/1.jpg";
      state.pending = [pendingImage({ rawStoragePath: foreign }), pendingImage({ id: "img-2", rawStoragePath: "user-1/../user-2/x.jpg" })];
      const list = await request(app).get("/api/admin/pending-pin-images").set("Authorization", "Bearer t");
      expect(list.body.images.map((i: { rawSignedUrl: string | null }) => i.rawSignedUrl)).toEqual([null, null]);
      expect(state.rawUrlCalls).toEqual([]);

      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      state.image = pendingImage({ rawStoragePath: foreign });
      expect((await reject()).status).toBe(200);
      expect(state.rawRemoved).toEqual([]);
      expect(state.rawCleared).toEqual([]);
      spy.mockRestore();
    });

    it("does nothing for a row without a raw original", async () => {
      expect((await approve()).status).toBe(200);
      expect(state.rawRemoved).toEqual([]);
      expect(state.rawCleared).toEqual([]);
    });
  });
});
