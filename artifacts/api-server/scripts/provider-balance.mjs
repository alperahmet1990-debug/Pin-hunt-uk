/**
 * What's left with each paid provider: Pixian credits, Soldgraph allowance and
 * today's eBay Browse calls. Read-only and free (no credits are used); prints
 * numbers only, never keys. No database is touched.
 *
 *   node --env-file=.env.production scripts/provider-balance.mjs
 *   node --env-file=.env.production scripts/provider-balance.mjs --out ~/PinHunt-Private/balances.json
 *
 * See scripts/MAINTAINER-AUTOMATION.md.
 */
import fs from "node:fs/promises";
import { allBalances } from "./lib/provider-balance.mjs";

const outAt = process.argv.indexOf("--out");
const result = await allBalances(process.env);
const text = JSON.stringify(result, null, 2);
console.log(text);
if (outAt !== -1 && process.argv[outAt + 1]) await fs.writeFile(process.argv[outAt + 1], text + "\n");
