import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { idQuery, idQueryFor, mergeById, parsePinAndPopRef, pinhuntIdsFor } from "./pinAndPopIdSearch";

/** pins.external_identifiers and pin_external_ids, just enough for linkedPinhuntIds. */
function fakeDb(links: { direct?: string[]; viaTable?: Array<{ uuid: string; pinhuntId: string }> }): SupabaseClient {
  const from = (table: string) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      limit: async () => ({
        data: table === "pins"
          ? (links.direct ?? []).map((pinhunt_id) => ({ pinhunt_id }))
          : (links.viaTable ?? []).map((l) => ({ pin_id: l.uuid })),
        error: null,
      }),
      in: async (_col: string, uuids: string[]) => ({
        data: (links.viaTable ?? []).filter((l) => uuids.includes(l.uuid)).map((l) => ({ pinhunt_id: l.pinhuntId })),
        error: null,
      }),
    };
    return chain;
  };
  return { from } as unknown as SupabaseClient;
}

describe("idQuery", () => {
  it("reads a pasted Pin & Pop page or a named id as that Pin & Pop pin only", () => {
    expect(idQuery("https://pinandpop.com/pins/102829")).toEqual({ pinAndPopId: "102829", pinhuntId: "PHUK-10102829", alsoWords: false });
    expect(idQuery("P&P 102829")).toEqual({ pinAndPopId: "102829", pinhuntId: "PHUK-10102829", alsoWords: false });
    expect(idQuery("Pin & Pop #102829")).toEqual({ pinAndPopId: "102829", pinhuntId: "PHUK-10102829", alsoWords: false });
  });

  it("reads just a number as a Pin & Pop id that is also searched as words", () => {
    expect(idQuery("102829")).toEqual({ pinAndPopId: "102829", pinhuntId: "PHUK-10102829", alsoWords: true });
    expect(idQuery(" #1783 ")).toEqual({ pinAndPopId: "1783", pinhuntId: "PHUK-10001783", alsoWords: true });
  });

  it("reads a PinHunt id as that pin", () => {
    expect(idQuery("phuk-10102829")).toEqual({ pinAndPopId: null, pinhuntId: "PHUK-10102829", alsoWords: false });
  });

  it("leaves words, zero, and ids too long for an imported pin as they were", () => {
    expect(idQuery("Stitch 1783")).toBeNull();
    expect(idQuery("Louis & Ray Spinner")).toBeNull();
    expect(idQuery("0")).toBeNull();
    // A linked pin can still be found for a long id; there is just no imported PHUK id.
    expect(idQuery("P&P 12345678")).toEqual({ pinAndPopId: "12345678", pinhuntId: null, alsoWords: false });
  });

  it("keeps parsePinAndPopRef's existing answers", () => {
    expect(parsePinAndPopRef("pinandpop.com/pins/12")).toBe("12");
    expect(parsePinAndPopRef("https://evil.example/pinandpop.com/pins/1")).toBeNull();
    expect(parsePinAndPopRef("102829")).toBeNull();
  });
});

describe("idQueryFor", () => {
  it("inside a set, reads only a pasted page or named Pin & Pop id as an id", () => {
    expect(idQueryFor("https://pinandpop.com/pins/102829", "Set")).toMatchObject({ pinAndPopId: "102829", alsoWords: false });
    expect(idQueryFor("P&P 102829", "Set")).toMatchObject({ pinAndPopId: "102829" });
    expect(idQueryFor("102829", "Set")).toBeNull();
    expect(idQueryFor("PHUK-10102829", "Set")).toBeNull();
    expect(idQueryFor("102829", null)).toMatchObject({ pinAndPopId: "102829", alsoWords: true });
  });
});

describe("pinhuntIdsFor", () => {
  it("returns the linked catalogue pins, then the imported pin, without repeats", async () => {
    const db = fakeDb({ direct: ["PHUK-00000042"], viaTable: [{ uuid: "u1", pinhuntId: "PHUK-00000043" }] });
    expect(await pinhuntIdsFor(idQuery("102829")!, db)).toEqual(["PHUK-00000042", "PHUK-00000043", "PHUK-10102829"]);
    const imported = fakeDb({ direct: ["PHUK-10102829"] });
    expect(await pinhuntIdsFor(idQuery("P&P 102829")!, imported)).toEqual(["PHUK-10102829"]);
  });

  it("looks up a PinHunt id directly, with no link lookup", async () => {
    const db = { from: () => { throw new Error("no lookup expected"); } } as unknown as SupabaseClient;
    expect(await pinhuntIdsFor(idQuery("PHUK-00000042")!, db)).toEqual(["PHUK-00000042"]);
  });
});

describe("mergeById", () => {
  it("puts id matches first and drops repeats, up to the limit", () => {
    const pin = (id: string) => ({ id });
    expect(mergeById([pin("a")], [pin("b"), pin("a"), pin("c")], 2)).toEqual([pin("a"), pin("b")]);
  });
});
