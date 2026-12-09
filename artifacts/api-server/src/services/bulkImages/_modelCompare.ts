// TEMPORARY one-off model comparison (not committed). Read-only: no writes to the database.
import { createClient } from "@supabase/supabase-js";
import { createSupabasePinRepository } from "@workspace/pin-repository";
import { createPipelineDeps } from "./deps";
import { download, forMatching } from "./pipeline";
import { parseHint } from "./match";
import { batchSets } from "./batchStats";

export async function run(opts: { models: string[]; n: number; seed: number }) {
  if (process.env.PINHUNT_ENV !== "staging") throw new Error("staging only");
  const url = process.env.SUPABASE_URL!, key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const db = createClient(url, key, { auth: { persistSession: false } });
  const deps = createPipelineDeps({ db, repository: createSupabasePinRepository(url, key, { boundedSearch: true }) });
  const { data, error } = await db.from("bulk_image_items")
    .select("id, batch_id, original_path, matched_pinhunt_id, description, candidates, match_method")
    .in("status", ["confirmed", "cleaning", "cleaned", "published"]).not("matched_pinhunt_id", "is", null).limit(5000);
  if (error) throw new Error(error.message);
  // Deterministic shuffle, then spread across batches.
  let s = opts.seed; const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const rows = [...data!].filter((r: any) => r.description?.hint).sort(() => rnd() - 0.5).slice(0, opts.n);
  const setsCache = new Map<string, string[]>();
  const out: any[] = [];
  for (const [i, r] of rows.entries()) {
    if (!setsCache.has(r.batch_id)) setsCache.set(r.batch_id, await batchSets(db, r.batch_id).catch(() => []));
    const sets = setsCache.get(r.batch_id)!;
    const original = await download(db, r.original_path);
    const photo = await forMatching(original);
    const hint = parseHint((r as any).description?.hint);
    const origAt = ((r as any).candidates ?? []).findIndex((c: any) => c.pinhuntId === r.matched_pinhunt_id);
    const rec: any = { id: r.id, batch: r.batch_id.slice(0, 8), expected: r.matched_pinhunt_id, hint: !!hint, method: (r as any).match_method, originalRank: origAt >= 0 ? origAt + 1 : null };
    const variants = opts.models.flatMap((m) => [{ m, useHint: true, k: m + '+hint' }, { m, useHint: false, k: m }]);
    await Promise.all(variants.map(async ({ m, useHint, k }) => {
      const t0 = Date.now();
      try {
        process.env.OPENAI_BULK_MATCH_MODEL = m; // read synchronously when match() starts
        const p = deps.match(photo, { ...(sets.length ? { sets } : {}), original, ...(hint && useHint ? { hint } : {}) });
        const res = await p;
        const at = res.candidates.findIndex((c) => c.pinhuntId === r.matched_pinhunt_id);
        rec[k] = { rank: at >= 0 ? at + 1 : null, band: res.band, top: res.candidates[0]?.pinhuntId ?? null, conf: res.topConfidence, calls: res.aiCalls, inTok: res.inputTokens, outTok: res.outputTokens, ms: Date.now() - t0 };
      } catch (e) { rec[k] = { error: String((e as Error).message).slice(0, 120), ms: Date.now() - t0 }; }
    }));
    out.push(rec);
    console.error(`${i + 1}/${rows.length}`, variants.map(({ k }) => `${k}:${rec[k].rank ?? rec[k].error ?? "miss"}`).join(" "));
  }
  return out;
}
