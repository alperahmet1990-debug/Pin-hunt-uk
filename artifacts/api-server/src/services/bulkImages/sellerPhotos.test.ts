import { describe, expect, it } from "vitest";
import { cleanQuery, ebayThumb, parseCheck, parseStatus } from "./sellerPhotos";

describe("seller photos helpers", () => {
  it("shrinks eBay pictures to thumbnails and ignores other hosts", () => {
    expect(ebayThumb("https://i.ebayimg.com/images/g/wfoAAOSwW41nGtKQ/s-l1600.jpg")).toBe("https://i.ebayimg.com/images/g/wfoAAOSwW41nGtKQ/s-l300.jpg");
    expect(ebayThumb("https://evil.example/images/s-l1600.jpg")).toBeNull();
    expect(ebayThumb("https://i.ebayimg.com.evil.example/x/s-l1600.jpg")).toBeNull();
    expect(ebayThumb(null)).toBeNull();
    expect(ebayThumb("not a url")).toBeNull();
  });

  it("accepts only known statuses and checks", () => {
    expect(parseStatus("queued")).toBe("queued");
    expect(parseStatus("published")).toBeNull();
    expect(parseCheck("possible_new_pin")).toBe("possible_new_pin");
    expect(parseCheck(["has_image"])).toBeNull();
  });

  it("keeps search text plain, so it can't widen the pattern or break the filter", () => {
    expect(cleanQuery("  Stitch  ")).toBe("Stitch");
    expect(cleanQuery("%")).toBeNull();
    expect(cleanQuery("a")).toBeNull();
    expect(cleanQuery("mickey,(ears)*_%")).toBe("mickey ears");
    expect(cleanQuery("x".repeat(300))).toHaveLength(100);
    expect(cleanQuery(42)).toBeNull();
  });
});
