/**
 * Read-only catalogue lookups for the scan-bench intake, behind an explicit
 * `--catalogue staging|production` flag. Nothing is ever written.
 *
 * Before any connection (assertCatalogueTarget, pure):
 *   1. the env named on the command line is "staging" or "production", and
 *      PINHUNT_ENV says exactly the same (so the env file loaded is that one);
 *   2. STAGING_PROJECT_REF and PRODUCTION_PROJECT_REF are both valid and
 *      different;
 *   3. SUPABASE_URL is https://<that env's ref>.supabase.co;
 *   4. for staging, the ref isn't production (PRODUCTION_PROJECT_REF or any
 *      local production .env, as scripts/lib/staging-guard.mjs);
 *   5. a key is set (SUPABASE_SERVICE_ROLE_KEY: reference-only Pin & Pop
 *      images and non-public pins are invisible to the anon key).
 * Then, on the connection (assertCatalogueMarker): the database's own marker,
 * pinhunt_environment() (073 runbook), must name the same env.
 *
 * The client is scripts/lib/rest-client.mjs wrapped by readOnlyClient: only
 * select queries and an allow-listed read-only RPC can run; insert, upsert,
 * update and delete throw before any request.
 */
import { createRestClient } from "../../lib/rest-client.mjs";
import { isValidRef, productionRefs, refFromSupabaseUrl } from "../../lib/staging-guard.mjs";
import { normaliseCatalogueRow } from "./intake-core.mjs";

export const CATALOGUE_ENVS = Object.freeze(["staging", "production"]);
const READ_ONLY_RPCS = new Set(["pinhunt_environment"]);
const WRITE_METHODS = new Set(["insert", "upsert", "update", "delete"]);

/** Checks 1–5. Throws with a reason (no secret is ever in it); returns { env, ref, url }. */
export function assertCatalogueTarget(env, which, { production } = {}) {
  if (!CATALOGUE_ENVS.includes(which)) throw new Error(`--catalogue must be followed by staging or production (got "${which ?? ""}").`);
  if (env.PINHUNT_ENV !== which) throw new Error(`PINHUNT_ENV must be "${which}" (load that env file with --env-file).`);
  const staging = String(env.STAGING_PROJECT_REF ?? "").trim();
  const prod = String(env.PRODUCTION_PROJECT_REF ?? "").trim();
  if (!isValidRef(staging) || !isValidRef(prod)) throw new Error("STAGING_PROJECT_REF and PRODUCTION_PROJECT_REF must both be set, so the target can be told apart.");
  if (staging === prod) throw new Error("STAGING_PROJECT_REF and PRODUCTION_PROJECT_REF are the same project.");
  const ref = which === "staging" ? staging : prod;
  if (refFromSupabaseUrl(env.SUPABASE_URL) !== ref) throw new Error(`SUPABASE_URL is not https://<${which.toUpperCase()}_PROJECT_REF>.supabase.co.`);
  if (which === "staging" && (production ?? productionRefs(env)).has(ref)) {
    throw new Error("the staging target is a production project (it matches PRODUCTION_PROJECT_REF or a local .env).");
  }
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error(`SUPABASE_SERVICE_ROLE_KEY (${which}) is not set.`);
  return { env: which, ref, url: `https://${ref}.supabase.co` };
}

/** Wraps a rest client so only reads can run. */
export function readOnlyClient(client) {
  const guardQuery = (q) => new Proxy(q, {
    get(target, prop, receiver) {
      if (WRITE_METHODS.has(prop)) return () => { throw new Error(`read-only catalogue client: ${String(prop)} is not allowed`); };
      if (prop === "then") {
        return (resolve, reject) => {
          if (target.method !== "GET") return Promise.reject(new Error("read-only catalogue client: only GET queries may run")).then(resolve, reject);
          return target.then(resolve, reject);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      if (typeof v !== "function") return v;
      return (...args) => {
        const out = v.apply(target, args);
        return out === target ? receiver : out;
      };
    },
  });
  return {
    from: (table) => guardQuery(client.from(table)),
    rpc: (fn, args) => {
      if (!READ_ONLY_RPCS.has(fn)) return Promise.reject(new Error(`read-only catalogue client: rpc ${fn} is not allowed`));
      return client.rpc(fn, args);
    },
  };
}

/** The database's own marker must name the same env. */
export async function assertCatalogueMarker(db, which) {
  const { data, error } = await db.rpc("pinhunt_environment");
  if (error) throw new Error("couldn't read pinhunt_environment() (the project marker). Nothing was looked up.");
  if (data !== which) throw new Error(`this database says it is "${data}", not "${which}". Nothing was looked up.`);
}

/** Guard, connect read-only, check the marker. Exits on failure. */
export async function connectCatalogue(env, which, { fetchImpl = fetch, exit = (code) => process.exit(code) } = {}) {
  try {
    const target = assertCatalogueTarget(env, which);
    const db = readOnlyClient(createRestClient(target.url, env.SUPABASE_SERVICE_ROLE_KEY, fetchImpl));
    await assertCatalogueMarker(db, which);
    console.log(`[bench-intake] catalogue: ${which} project ${target.ref} (read-only)`);
    return { db, target };
  } catch (err) {
    console.error(`[bench-intake] Refusing to look up the catalogue: ${err.message}`);
    exit(1);
    throw err;
  }
}

const PIN_COLUMNS = "id,pinhunt_id,title,collection,brand,manufacturer,origin,edition_type,limited_edition_size,release_year,image_url";
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

/**
 * Catalogue details for these pinhunt ids, read-only: Map<pinhuntId, row>
 * (normaliseCatalogueRow shape, plus collectionSize). Ids not found are absent.
 */
export async function lookupPins(db, pinhuntIds) {
  const out = new Map();
  const uuidToId = new Map();
  for (const ids of chunks([...new Set(pinhuntIds)], 100)) {
    const { data, error } = await db.from("pins").select(PIN_COLUMNS).in("pinhunt_id", ids);
    if (error) throw new Error(`pins lookup failed: ${error.message}`);
    for (const r of data ?? []) {
      out.set(String(r.pinhunt_id).toUpperCase(), { ...r });
      uuidToId.set(r.id, String(r.pinhunt_id).toUpperCase());
    }
  }
  // Pin & Pop reference-only pictures (what verify compares when there's no public photo).
  for (const uuids of chunks([...uuidToId.keys()], 100)) {
    const { data, error } = await db.from("pin_images").select("pin_id")
      .eq("source", "pin_and_pop").eq("image_type", "reference").in("pin_id", uuids);
    if (error) throw new Error(`reference image lookup failed: ${error.message}`);
    for (const r of data ?? []) {
      const id = uuidToId.get(r.pin_id);
      if (id) out.get(id).has_reference_image = true;
    }
  }
  // Collection sizes, for the "similar variants" segment.
  const sizes = new Map();
  for (const collection of new Set([...out.values()].map((r) => r.collection).filter(Boolean))) {
    const { count, error } = await db.from("pins").select("id", { count: "exact", head: true }).eq("collection", collection);
    if (error) throw new Error(`set size lookup failed for "${collection}": ${error.message}`);
    if (typeof count === "number") sizes.set(collection, count);
  }
  const result = new Map();
  for (const [id, r] of out) result.set(id, normaliseCatalogueRow({ ...r, collection_size: sizes.get(r.collection) ?? null }));
  return result;
}
