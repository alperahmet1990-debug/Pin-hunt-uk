import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { applyAll, assertGuarded, checkTarget, parseArgs, resolvePicks, ROLLOUT_DIR } from "./production-sql.mjs";
import { main } from "../apply-production-sql.mjs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const GUARD = `do $$
begin
  if exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'staging';
  end if;
  if (select public.pinhunt_environment()) is distinct from 'production' then
    raise exception 'not production';
  end if;
end $$;`;

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });

describe("parseArgs", () => {
  it("reads picks, files and flags", () => {
    expect(parseArgs(["--production", "r", "079", "095", "--file", "x.sql", "--apply"]))
      .toEqual({ production: "r", apply: true, picks: ["079", "095"], files: ["x.sql"] });
  });
  it("needs the ref and something to apply", () => {
    expect(() => parseArgs(["079"])).toThrow(/--production/);
    expect(() => parseArgs(["--production", "r"])).toThrow(/Name the migrations/);
    expect(() => parseArgs(["--production"])).toThrow(/needs a value/);
  });
});

describe("resolvePicks", () => {
  const files = ["079_a.PRODUCTION.sql", "090_b.PRODUCTION.sql", "notes.md", "091_c.PRODUCTION.sql"];
  it("keeps the order given and resolves numbers", () => {
    expect(resolvePicks(["090", "079"], files)).toEqual([`${ROLLOUT_DIR}/090_b.PRODUCTION.sql`, `${ROLLOUT_DIR}/079_a.PRODUCTION.sql`]);
  });
  it("refuses unknown or ambiguous picks", () => {
    expect(() => resolvePicks(["080"], files)).toThrow(/no production copy/);
    expect(() => resolvePicks(["09"], ["09_x.PRODUCTION.sql", "09_y.PRODUCTION.sql"])).toThrow(/more than one/);
  });
});

describe("assertGuarded", () => {
  it("accepts the guard first, after comments and an optional begin", () => {
    expect(() => assertGuarded("a", `-- header\n-- more\n\n${GUARD}\ncreate table t();`)).not.toThrow();
    expect(() => assertGuarded("b", `-- header\nbegin;\n\n${GUARD}\ncreate table t();\ncommit;`)).not.toThrow();
  });
  it("refuses a file whose first statement isn't the guard", () => {
    expect(() => assertGuarded("c", `create table t();\n${GUARD}`)).toThrow(/isn't the production guard/);
    expect(() => assertGuarded("d", `-- only comments`)).toThrow(/isn't the production guard/);
  });
  it("refuses a guard missing one of the two checks", () => {
    const staging = GUARD.replace(/  if \(select public\.pinhunt_environment[\s\S]*?end if;\n/, "");
    expect(() => assertGuarded("e", staging)).toThrow(/both production checks/);
    const marker = GUARD.replace(/  if exists \(select 1 from storage[\s\S]*?end if;\n/, "");
    expect(() => assertGuarded("f", marker)).toThrow(/both production checks/);
  });
  it("accepts every committed production copy", () => {
    const dir = path.join(ROOT, ROLLOUT_DIR);
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".PRODUCTION.sql"))) {
      expect(() => assertGuarded(f, fs.readFileSync(path.join(dir, f), "utf8")), f).not.toThrow();
    }
  });
});

describe("checkTarget", () => {
  it("passes only for production with no staging marker", async () => {
    const ok = vi.fn(async () => reply(201, [{ environment: "production", has_staging_marker: false }]));
    await expect(checkTarget({ fetch: ok, token: "t", ref: "r" })).resolves.toBeUndefined();
    for (const row of [{ environment: "staging", has_staging_marker: false }, { environment: "production", has_staging_marker: true }, {}]) {
      const f = vi.fn(async () => reply(201, [row]));
      await expect(checkTarget({ fetch: f, token: "t", ref: "r" })).rejects.toThrow(/not production/);
    }
  });
});

describe("applyAll", () => {
  it("stops at the first failure, sends nothing after it, and still reloads the schema", async () => {
    const sent = [];
    const f = vi.fn(async (_url, init) => {
      const q = JSON.parse(init.body).query;
      sent.push(q);
      return q === "B" ? reply(400, { message: "ERROR: guard said no" }) : reply(201, []);
    });
    const log = vi.fn();
    const r = await applyAll([{ name: "a", sql: "A" }, { name: "b", sql: "B" }, { name: "c", sql: "C" }], { fetch: f, token: "t", ref: "r", log });
    expect(r).toEqual({ done: ["a"], failed: { name: "b", reason: "HTTP 400: ERROR: guard said no" }, notSent: ["c"] });
    expect(sent).toEqual(["A", "B", "notify pgrst, 'reload schema';"]);
  });
  it("doesn't reload when nothing was applied", async () => {
    const f = vi.fn(async () => reply(400, { message: "no" }));
    const r = await applyAll([{ name: "a", sql: "A" }], { fetch: f, token: "t", ref: "r", log: () => {} });
    expect(r.done).toEqual([]);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("main", () => {
  const REF = "abcdefghijklmnopqrst";
  const env = {
    PINHUNT_ENV: "production", PRODUCTION_PROJECT_REF: REF, STAGING_PROJECT_REF: "tsrqponmlkjihgfedcba",
    SUPABASE_URL: `https://${REF}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "k", SUPABASE_ACCESS_TOKEN: "pat",
  };
  const prodCheck = vi.fn(async () => reply(201, [{ environment: "production", has_staging_marker: false }]));

  it("refuses before any request when the settings aren't production", async () => {
    const f = vi.fn();
    await expect(main(["--production", REF, "079"], { ...env, PINHUNT_ENV: "staging" }, { log: () => {}, fetchImpl: f })).rejects.toThrow(/PINHUNT_ENV/);
    await expect(main(["--production", "wrongwrongwrongwrong", "079"], env, { log: () => {}, fetchImpl: f })).rejects.toThrow(/--production/);
    await expect(main(["--production", REF, "079"], { ...env, SUPABASE_ACCESS_TOKEN: "" }, { log: () => {}, fetchImpl: f })).rejects.toThrow(/SUPABASE_ACCESS_TOKEN/);
    expect(f).not.toHaveBeenCalled();
  });

  it("a dry run sends only the read-only check and never asks to confirm", async () => {
    prodCheck.mockClear();
    const confirm = vi.fn();
    const r = await main(["--production", REF, "091", "097"], env, { log: () => {}, fetchImpl: prodCheck, confirm });
    expect(r).toEqual({ applied: false });
    expect(prodCheck).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("--apply confirms once, then applies in order", async () => {
    const sent = [];
    const f = vi.fn(async (_u, init) => { sent.push(JSON.parse(init.body).query); return sent.length === 1 ? reply(201, [{ environment: "production", has_staging_marker: false }]) : reply(201, []); });
    const confirm = vi.fn(async () => {});
    const r = await main(["--production", REF, "097", "091", "--apply"], env, { log: () => {}, fetchImpl: f, confirm });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(r.done.map((n) => path.basename(n))).toEqual(["097_coverage_revoke_anon.PRODUCTION.sql", "091_coverage_search_path.PRODUCTION.sql"]);
    expect(sent.at(-1)).toBe("notify pgrst, 'reload schema';");
  });

  it("nothing is applied when the confirmation doesn't match", async () => {
    const f = vi.fn(async () => reply(201, [{ environment: "production", has_staging_marker: false }]));
    const confirm = vi.fn(async () => { throw new Error("confirmation didn't match. Nothing was changed."); });
    await expect(main(["--production", REF, "091", "--apply"], env, { log: () => {}, fetchImpl: f, confirm })).rejects.toThrow(/didn't match/);
    expect(f).toHaveBeenCalledTimes(1); // the read-only check only
  });
});
