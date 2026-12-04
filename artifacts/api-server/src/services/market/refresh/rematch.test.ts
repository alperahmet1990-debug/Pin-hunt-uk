import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { CataloguePin } from "@workspace/pin-repository";
import { findRejections, parseRematchArgs, RematchUsageError, sourceLang } from "./rematch";
import type { PinRef } from "./types";

const pins = JSON.parse(fs.readFileSync(path.join(__dirname, "../__fixtures__/pins.json"), "utf8")) as Record<string, CataloguePin>;
const noFile = () => { throw new Error("no file"); };

describe("parseRematchArgs", () => {
  it("is a dry run by default and reads ids", () => {
    const o = parseRematchArgs(["--pinhunt-ids", "PHUK-10005856, PHUK-10002456,PHUK-10005856"], noFile);
    expect(o).toEqual({ pinhuntIds: ["PHUK-10005856", "PHUK-10002456"], apply: false });
  });
  it("takes --production and --apply", () => {
    expect(parseRematchArgs(["--production", "abc", "--apply"], noFile)).toMatchObject({ production: "abc", apply: true });
  });
  it("rejects unknown flags, missing values and bad ids", () => {
    expect(() => parseRematchArgs(["--force"], noFile)).toThrow(RematchUsageError);
    expect(() => parseRematchArgs(["--production"], noFile)).toThrow(RematchUsageError);
    expect(() => parseRematchArgs(["--pinhunt-ids", "1; drop table"], noFile)).toThrow(RematchUsageError);
  });
});

describe("sourceLang", () => {
  it("reads the source's country", () => {
    expect(sourceLang("soldgraph:ebay_gb_sold")).toBe("en");
    expect(sourceLang("soldgraph:ebay_fr_sold")).toBe("fr");
  });
});

describe("findRejections", () => {
  const ref: PinRef = { uuid: "00000000-0000-4000-8000-000000000001", pinhuntId: pins.hatbox.id, pin: pins.hatbox };
  const map = new Map([[ref.uuid, ref]]);
  const row = (title: string, externalId: string) => ({ sourceId: "soldgraph:ebay_gb_sold", externalId, pinUuid: ref.uuid, title });

  it("lists only the rows today's matcher rejects, with the reason", () => {
    const out = findRejections([
      row("Disney Haunted Mansion 50th Anniversary Hatbox Ghost Pin LE 2000", "1"),
      row("Loungefly Haunted Mansion Hatbox Ghost Pin", "2"),
    ], map);
    expect(out.map(c => [c.externalId, c.reason])).toEqual([["2", "other_maker"]]);
  });
  it("skips rows whose pin was not loaded", () => {
    expect(findRejections([{ ...row("Loungefly pin", "3"), pinUuid: "other" }], map)).toEqual([]);
  });
});
