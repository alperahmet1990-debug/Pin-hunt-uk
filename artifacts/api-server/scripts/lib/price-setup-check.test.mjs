import { describe, expect, it, vi } from "vitest";
import { interpretPriceSetup, probePriceSetup } from "./price-setup-check.mjs";

const reply = (status, body = {}) => ({ status, json: async () => body });

function server({ get = reply(200, { estimates: [], ebayConfigured: true, refreshEnabled: false }), refresh = reply(404), anon = reply(404), authed = reply(200, {}) } = {}) {
  return vi.fn(async (url, init = {}) => {
    if (url.endsWith("/market-value/refresh")) return refresh;
    if (url.endsWith("/market-value")) return get;
    if (url.endsWith("/price-request")) return init.headers?.Authorization ? authed : anon;
    if (url.endsWith("/market-valuations")) return reply(200, { valuations: [] });
    return reply(404);
  });
}

const run = async (opts, token = null) => interpretPriceSetup(await probePriceSetup({ api: "https://x.test/api/", token, fetchImpl: server(opts) }));
const states = (lines) => lines.map(([s]) => s);
const text = (lines) => lines.map(([, t]) => t).join("\n");

describe("price setup check", () => {
  it("everything off (production today)", async () => {
    const lines = await run({});
    expect(text(lines)).toMatch(/Live eBay listings refresh is OFF/);
    expect(text(lines)).toMatch(/Sold prices are OFF/);
  });

  it("live on, sold on, token: reports markets and Soldgraph", async () => {
    const lines = await run({ refresh: reply(401), anon: reply(401), authed: reply(200, { requestsOpen: false, markets: ["UK"] }) }, "tok");
    expect(text(lines)).toMatch(/refresh is ON/);
    expect(text(lines)).toMatch(/Published markets: UK/);
    expect(text(lines)).toMatch(/Soldgraph is off/);
  });

  it("all open", async () => {
    const lines = await run({ refresh: reply(401), anon: reply(401), authed: reply(200, { requestsOpen: true, markets: ["UK", "US"] }) }, "tok");
    expect(states(lines)).not.toContain("off");
    expect(text(lines)).toMatch(/"Get a price" is OPEN/);
  });

  it("no published market", async () => {
    const lines = await run({ anon: reply(401), authed: reply(200, { requestsOpen: false, markets: [] }) }, "tok");
    expect(text(lines)).toMatch(/MARKET_VALUATION_PUBLISHED_MARKETS/);
  });

  it("an older server without refreshEnabled is flagged", async () => {
    const lines = await run({ get: reply(200, { estimates: [], ebayConfigured: true }) });
    expect(text(lines)).toMatch(/Redeploy the API/);
  });

  it("only signs requests when a token is given, and only GETs with it", async () => {
    const f = server({ anon: reply(401) });
    await probePriceSetup({ api: "https://x.test/api", token: "tok", fetchImpl: f });
    const signed = f.mock.calls.filter(([, init]) => init?.headers?.Authorization);
    expect(signed.length).toBe(2);
    for (const [, init] of signed) expect(init.method).toBeUndefined();
    const post = f.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post[1].headers).toBeUndefined();
  });

  it("unreachable server", async () => {
    const f = vi.fn(async () => { throw new Error("ENOTFOUND"); });
    const lines = interpretPriceSetup(await probePriceSetup({ api: "https://x.test/api", fetchImpl: f }));
    expect(text(lines)).toMatch(/Couldn't reach the API/);
  });

  it("rejects a malformed pin id", async () => {
    await expect(probePriceSetup({ api: "https://x.test/api", pinId: "1; drop", fetchImpl: server() })).rejects.toThrow();
  });
});
