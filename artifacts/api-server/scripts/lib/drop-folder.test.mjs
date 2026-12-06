import { describe, expect, it } from "vitest";
import {
  firstNotice, queueArgs,
  PINHUNT_SOURCE, archiveName, batchIdFrom, doneName, folderName, isInboxChange, planInbox, sourcesFromSellers,
} from "./drop-folder.mjs";

const seller = (o) => ({
  platform: "ebay", platform_username: "x", display_name: "X", status: "active", revoked_at: null,
  allow_public_display: true, allow_modification: true, permission_evidence: "eBay message", ...o,
});

describe("sourcesFromSellers", () => {
  it("puts PinHunt first and only includes sellers allowed to display and modify", () => {
    const s = sourcesFromSellers([
      seller({ platform_username: "b", display_name: "Bee Pins" }),
      seller({ platform_username: "a", display_name: "Ace" }),
      seller({ platform_username: "nod", display_name: "No Display", allow_public_display: false }),
      seller({ platform_username: "nom", display_name: "No Modify", allow_modification: false }),
      seller({ platform_username: "rev", display_name: "Revoked", revoked_at: "2026-12-01" }),
      seller({ platform_username: "sus", display_name: "Suspended", status: "suspended" }),
      seller({ platform: "direct", platform_username: "pinhunt", display_name: "PinHunt" }),
    ]);
    expect(s.map((x) => x.folder)).toEqual([PINHUNT_SOURCE.folder, "Ace", "Bee Pins"]);
    expect(s[1].rel).toBe("Sellers/Ace");
  });

  it("keeps two sellers with the same display name apart", () => {
    const s = sourcesFromSellers([seller({ platform_username: "one", display_name: "Pins" }), seller({ platform_username: "two", display_name: "Pins" })]);
    expect(s.slice(1).map((x) => x.folder)).toEqual(["Pins", "Pins (two)"]);
  });
});

describe("folderName", () => {
  it("removes characters iCloud and macOS can't use", () => {
    expect(folderName('My/D: Pins*?')).toBe("My D Pins");
    expect(folderName("...hidden")).toBe("hidden");
    expect(folderName("")).toBe("Unnamed seller");
  });
});

describe("planInbox", () => {
  const now = 1_000_000;
  const f = (name, o = {}) => ({ name, isFile: true, size: 10, mtimeMs: now - 60_000, ...o });
  it("sorts entries into ready, waiting, placeholders and ignored", () => {
    const p = planInbox([
      f("b.HEIC"), f("a.jpg"), f("new.png", { mtimeMs: now - 1000 }), f("empty.jpg", { size: 0 }),
      f(".IMG_9.HEIC.icloud"), f(".notes.txt.icloud"), f("notes.pdf"), f(".DS_Store"), f("Activity log.txt"),
      { name: "Done", isFile: false },
    ], { now });
    expect(p.ready).toEqual(["a.jpg", "b.HEIC"]);
    expect(p.waiting).toEqual(["new.png", "empty.jpg"]);
    expect(p.placeholders).toEqual([".IMG_9.HEIC.icloud"]);
    expect(p.ignored).toEqual(["notes.pdf"]);
  });
});

describe("archiveName", () => {
  it("is unique per content and converts HEIC to jpg", () => {
    expect(archiveName("IMG_0001.HEIC", "abcdef0123456789")).toBe("drop-abcdef012345-IMG_0001.jpg");
    expect(archiveName("my photo (1).JPEG", "ff00ff00ff00ff")).toBe("drop-ff00ff00ff00-my-photo-1.jpg");
    expect(archiveName("IMG_0001.HEIC", "1111")).not.toBe(archiveName("IMG_0001.HEIC", "2222"));
  });
});

describe("doneName", () => {
  it("adds a number when the name is taken that day", () => {
    expect(doneName("2026-12-06", "a.jpg", new Set())).toBe("2026-12-06/a.jpg");
    expect(doneName("2026-12-06", "a.jpg", new Set(["a.jpg", "a (2).jpg"]))).toBe("2026-12-06/a (3).jpg");
  });
});

describe("batchIdFrom / isInboxChange", () => {
  it("reads the queue output", () => {
    expect(batchIdFrom('queue:\n{\n  "queued": 3,\n  "batchId": "0f8fad5b-d9cb-469f-a165-70867728950e"\n}')).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(batchIdFrom('{"batchId": null}')).toBeNull();
  });
  it("ignores the tool's own writes", () => {
    expect(isInboxChange("Sellers/Ace/IMG_1.HEIC")).toBe(true);
    expect(isInboxChange("Sellers/Ace/Done/2026-12-06/IMG_1.HEIC")).toBe(false);
    expect(isInboxChange("PinHunt photos/Problems/x.jpg.txt")).toBe(false);
    expect(isInboxChange("Activity log.txt")).toBe(false);
  });
});

describe("queueArgs", () => {
  it("queues only this pass's own uploads, never the seller's older listings", () => {
    const args = queueArgs(["--platform", "ebay", "--seller", "ace"], "2026-12-06T10:00:00.000Z");
    expect(args[0]).toBe("queue");
    expect(args.slice(args.indexOf("--source"), args.indexOf("--source") + 2)).toEqual(["--source", "seller_upload"]);
    expect(args.slice(args.indexOf("--since"), args.indexOf("--since") + 2)).toEqual(["--since", "2026-12-06T10:00:00.000Z"]);
    expect(args).toContain("--apply");
  });
});

describe("firstNotice", () => {
  it("reports each key once", () => {
    const seen = new Set();
    expect(firstNotice(seen, ["a/1.jpg", "a/2.jpg"])).toEqual(["a/1.jpg", "a/2.jpg"]);
    expect(firstNotice(seen, ["a/1.jpg", "a/3.jpg"])).toEqual(["a/3.jpg"]);
    expect(firstNotice(seen, ["a/1.jpg"])).toEqual([]);
  });
});
