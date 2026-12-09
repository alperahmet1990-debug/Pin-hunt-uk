import fs from "node:fs";
import path from "node:path";
import { loadMarketRefresh } from "./lib/market-refresh-loader.mjs";
const mod = await loadMarketRefresh(path.resolve("src/services/bulkImages/_modelCompare.ts"));
const out = await mod.run({ models: ["gpt-5.6-luna", "gpt-6-luna"], n: Number(process.argv[2] ?? 40), seed: 20261209 });
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
console.error("done", out.length);
