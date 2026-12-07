import { describe, expect, it, vi } from "vitest";

// #930: the board queue tells listeners when a board's run ends, once per run.
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  getScan: async () => null, // processBoardScan returns straight away
}));

import { enqueue, onBoardFinished } from "./pipeline";

describe("onBoardFinished", () => {
  it("is called once when a board's run ends, and a throwing listener doesn't stop the queue", async () => {
    const seen: string[] = [];
    const offBad = onBoardFinished(() => { throw new Error("boom"); });
    const off = onBoardFinished((id) => seen.push(id));
    enqueue("board-1");
    enqueue("board-2");
    await vi.waitFor(() => expect(seen.sort()).toEqual(["board-1", "board-2"]));
    off();
    offBad();
    enqueue("board-3");
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).not.toContain("board-3");
  });
});
