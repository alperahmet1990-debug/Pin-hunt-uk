/**
 * The logic behind scripts/apply-production-sql.mjs: pick the guarded
 * production SQL files, check each one starts with the production guard, and
 * run them in order through the Supabase Management API, stopping at the
 * first failure. Kept free of network and disk side effects so it can be
 * tested; every call comes in through `deps`.
 *
 * The SQL files themselves stay the safety net: each one opens with a
 * `do $$ … $$` block that raises unless the database says it is production
 * (no staging marker bucket, pinhunt_environment() = 'production'). This
 * module refuses any file whose first statement isn't such a block, so a file
 * without its own guard can never be sent.
 */
import crypto from "node:crypto";
import path from "node:path";

export const ROLLOUT_DIR = "supabase/verify/production-rollout";
export const MANAGEMENT_API = "https://api.supabase.com";

/** Both production checks the guard block must contain (see build-production-migrations.mjs). */
const GUARD_NEEDS = [
  /if\s+exists\s*\(\s*select\s+1\s+from\s+storage\.buckets\s+where\s+id\s*=\s*'pinhunt-staging-marker'\s*\)\s*then\s+raise\s+exception/i,
  /pinhunt_environment\(\)\s*\)?\s*is\s+distinct\s+from\s+'production'\s*then\s+raise\s+exception/i,
];

/** `--production <ref> 079 095 --file x.sql --apply` → options. Throws on bad input. */
export function parseArgs(argv) {
  const out = { production: null, apply: false, picks: [], files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v == null || v.startsWith("--")) throw new Error(`${a} needs a value.`);
      return v;
    };
    if (a === "--production") out.production = value();
    else if (a === "--apply") out.apply = true;
    else if (a === "--file") out.files.push(value());
    else if (a.startsWith("--")) throw new Error(`Unknown option ${a}.`);
    else out.picks.push(a);
  }
  if (!out.production) throw new Error("--production <production project ref> is required.");
  if (!out.picks.length && !out.files.length) throw new Error("Name the migrations to apply, e.g. 079 095, or --file <path>.");
  return out;
}

/**
 * Resolves "079" (or a full file name) to exactly one
 * supabase/verify/production-rollout/<name>.PRODUCTION.sql, in the order given.
 * `available` is the folder's file list.
 */
export function resolvePicks(picks, available) {
  const prod = available.filter((f) => f.endsWith(".PRODUCTION.sql")).sort();
  return picks.map((p) => {
    const hits = prod.filter((f) => f === p || f.startsWith(`${p}_`) || f === `${p}.PRODUCTION.sql`);
    if (hits.length !== 1) {
      throw new Error(hits.length ? `"${p}" matches more than one file: ${hits.join(", ")}` : `no production copy for "${p}" in ${ROLLOUT_DIR}`);
    }
    return path.posix.join(ROLLOUT_DIR, hits[0]);
  });
}

/** Removes `--` comments and blank space from the start of the text. */
function stripLeading(sql) {
  let s = sql;
  for (;;) {
    const t = s.replace(/^\s+/, "");
    if (t.startsWith("--")) { const nl = t.indexOf("\n"); s = nl === -1 ? "" : t.slice(nl + 1); continue; }
    return t;
  }
}

/**
 * Throws unless the first statement (after comments and an optional `begin;`)
 * is a `do $$ … $$` block holding both production checks.
 */
export function assertGuarded(name, sql) {
  let s = stripLeading(sql);
  if (/^begin\s*;/i.test(s)) s = stripLeading(s.replace(/^begin\s*;/i, ""));
  const m = /^do\s+\$\$([\s\S]*?)\$\$\s*;/i.exec(s);
  if (!m) throw new Error(`${name}: the first statement isn't the production guard (a do $$ … $$ block). Refusing to send it.`);
  for (const re of GUARD_NEEDS) {
    if (!re.test(m[1])) throw new Error(`${name}: its first block doesn't hold both production checks (staging marker bucket, pinhunt_environment()). Refusing to send it.`);
  }
}

export const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

/** Keeps a Postgres error readable and short; never echoes request content. */
export function errorText(status, body) {
  const msg = typeof body === "object" && body ? body.message ?? body.error ?? JSON.stringify(body) : String(body ?? "");
  return `HTTP ${status}: ${String(msg).slice(0, 500)}`;
}

/**
 * Runs `query` on the project through the Management API.
 * deps: { fetch, token, ref }. Resolves to the returned rows; throws on failure.
 */
export async function runQuery(query, { fetch: f, token, ref }) {
  const res = await f(`${MANAGEMENT_API}/v1/projects/${ref}/database/query`, {
    method: "POST",
    signal: AbortSignal.timeout(120_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(res.status, body));
  return Array.isArray(body) ? body : [];
}

export const TARGET_CHECK = `select public.pinhunt_environment() as environment,
  exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') as has_staging_marker`;

/** Read-only: what the database itself says it is. Throws unless production with no staging marker. */
export async function checkTarget(deps) {
  const rows = await runQuery(TARGET_CHECK, deps);
  const r = rows[0] ?? {};
  if (r.environment !== "production" || r.has_staging_marker !== false) {
    throw new Error(`the database says environment=${JSON.stringify(r.environment ?? null)}, staging marker=${JSON.stringify(r.has_staging_marker ?? null)}: not production. Nothing was changed.`);
  }
}

/**
 * Applies the files in order. Stops at the first failure (later files are not
 * sent), then reloads the PostgREST schema cache if anything was applied.
 * deps: { fetch, token, ref, log }. files: [{ name, sql }].
 */
export async function applyAll(files, deps) {
  const done = [];
  let failed = null;
  for (const file of files) {
    try {
      const rows = await runQuery(file.sql, deps);
      done.push(file.name);
      deps.log(`  applied ${file.name}${rows.length ? `: ${rows.length} row(s) returned` : ""}`);
      for (const row of rows.slice(0, 20)) deps.log(`    ${JSON.stringify(row)}`);
    } catch (err) {
      failed = { name: file.name, reason: err.message };
      deps.log(`  STOPPED at ${file.name}: ${err.message}`);
      break;
    }
  }
  const notSent = files.slice(done.length + (failed ? 1 : 0)).map((f) => f.name);
  if (done.length) {
    try {
      await runQuery("notify pgrst, 'reload schema';", deps);
      deps.log("  schema cache reloaded (notify pgrst)");
    } catch (err) {
      deps.log(`  WARNING: schema cache reload failed (${err.message}). Run: notify pgrst, 'reload schema';`);
    }
  }
  return { done, failed, notSent };
}
