/**
 * `experiment.mjs preflight` for the Soldgraph active run: every readiness
 * check in one list, before anyone approves spend. Pure: the script reads
 * the files (sample, plan preview, ledger, usage.json) and passes them in;
 * nothing here touches the network, a database or the disk. The API key is
 * only ever reported as present or absent.
 */
import { runGateRefusals, type UsageSnapshot } from "./core";
import { VALIDATION_COLUMNS } from "./analyse";
import { SG_ACTIVE_CREDIT_CEILING, type SgActivePlan } from "./sg-active";
import { recordsFromRows, validationHtml } from "./validation-page";

export type PreflightStatus = "ok" | "warn" | "fail";

export interface PreflightCheck {
  check: string;
  status: PreflightStatus;
  detail: string;
}

export interface PreflightInput {
  now: number;
  out: { path: string; exists: boolean; insideRepo: boolean; mode: number | null };
  sample: { path: string; sha256: string; pins: number; source: string };
  /** The plan active-run would send now (from the sample, seed and --uk-sold). */
  plan: SgActivePlan;
  /** plan-preview.json / plan.json in --out: their call keys, when present. */
  planFiles: Array<{ name: string; keys: string[] | null }>;
  /** toSend: requests still to send, worst case (remainingCalls on this ledger). */
  ledger: { exists: boolean; spent: number; unconfirmed: number; results: number; toSend: number };
  usage: { snapshot: UsageSnapshot | null; file: string | null };
  apiKeyPresent: boolean;
  maxCredits: number | null;
  /** The sold experiment folder (--sold), for the comparison and calibration. */
  sold: { path: string; plan: boolean; ledger: boolean; judgements: string | null } | null;
}

/** Render the active validation page from two fixture rows (accepted + rejected) and check it. */
export function validationTemplateCheck(): PreflightCheck {
  const row = (id: string, decision: string) =>
    VALIDATION_COLUMNS.map(c => ({
      id, decision, pinhunt_id: "PHUK-TEST", market: "UK", pin_title: "Test pin", listing_title: "Test listing",
      pin_image_url: "https://cat.example.test/pin.jpg", listing_image_url: `https://img.example.test/${id}.jpg`, listing_url: "https://www.ebay.co.uk/itm/1",
    } as Record<string, string>)[c] ?? "");
  try {
    const records = recordsFromRows([[...VALIDATION_COLUMNS], row("a", "accepted"), row("r", "rejected")]);
    const html = validationHtml(records, { generatedAt: new Date(0).toISOString(), listingKind: "active" });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    const ok = html.includes("https://cat.example.test/pin.jpg") && html.includes("https://img.example.test/a.jpg")
      && html.includes("https://img.example.test/r.jpg") && html.includes('"decision":"rejected"')
      && scripts.length === 1 && /img-src https:/.test(html);
    if (ok) new Function(scripts[0]); // parses
    return ok
      ? { check: "validation template", status: "ok", detail: "active-validation.html renders pin + listing images for accepted and rejected rows (fixture)" }
      : { check: "validation template", status: "fail", detail: "the fixture page is missing an image, a decision or its script" };
  } catch {
    return { check: "validation template", status: "fail", detail: "the fixture page did not render or its script does not parse" };
  }
}

const sameKeys = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

export function sgPreflight(i: PreflightInput): { checks: PreflightCheck[]; gate: string[] } {
  const c: PreflightCheck[] = [];
  const t = i.plan.totals;
  const keys = i.plan.calls.map(x => x.key);

  c.push(!i.out.exists
    ? { check: "--out folder", status: "fail", detail: `${i.out.path} does not exist` }
    : i.out.insideRepo
      ? { check: "--out folder", status: "fail", detail: "inside the repository" }
      : { check: "--out folder", status: i.out.mode === null || (i.out.mode & 0o077) === 0 ? "ok" : "warn", detail: `${i.out.path}${i.out.mode !== null ? ` (mode ${(i.out.mode & 0o777).toString(8)})` : ""}` });

  c.push({ check: "sample", status: i.sample.pins > 0 && i.sample.source !== "fixture" ? "ok" : "fail", detail: `${i.sample.pins} pins, source ${i.sample.source}, sha256 ${i.sample.sha256.slice(0, 16)}` });

  c.push({ check: "plan", status: t.worstCase <= SG_ACTIVE_CREDIT_CEILING ? "ok" : "fail", detail: `${i.plan.scenarios.join(" ")}${i.plan.ukSold ? " (with --uk-sold)" : ""}: worst case ${t.worstCase} credits, expected ≈ ${t.expected}; ceiling ${SG_ACTIVE_CREDIT_CEILING}` });
  if (!i.planFiles.length) c.push({ check: "plan file", status: "warn", detail: "no plan-preview.json or plan.json in --out (run active-plan --out)" });
  for (const f of i.planFiles) {
    if (f.keys === null) c.push({ check: `plan file ${f.name}`, status: "fail", detail: "unreadable" });
    else if (sameKeys(f.keys, keys)) c.push({ check: `plan file ${f.name}`, status: "ok", detail: `same ${keys.length} requests as this sample, seed and --uk-sold setting` });
    else c.push({ check: `plan file ${f.name}`, status: f.name === "plan.json" ? "fail" : "warn", detail: `differs from the plan now (${f.keys.length} vs ${keys.length} requests): different sample, seed or --uk-sold${f.name === "plan.json" ? "; active-run will refuse this --out" : ""}` });
  }

  c.push(validationTemplateCheck());

  c.push(i.ledger.exists
    ? { check: "ledger", status: i.ledger.unconfirmed ? "warn" : "ok", detail: `${i.ledger.spent} credits spent, ${i.ledger.unconfirmed} unconfirmed, ${i.ledger.results} results` }
    : { check: "ledger", status: "ok", detail: "none yet (nothing spent from this --out)" });

  const u = i.usage.snapshot;
  if (!u) c.push({ check: "usage.json", status: "fail", detail: "missing: run `usage` within the hour before active-run" });
  else {
    const at = Date.parse(u.checkedAt);
    const ageMin = Number.isFinite(at) ? Math.round((i.now - at) / 60_000) : null;
    const avail = (u.remaining ?? 0) + (u.extra_requests ?? 0);
    c.push({
      check: "usage.json",
      status: ageMin !== null && ageMin >= 0 && ageMin <= 60 ? "ok" : "fail",
      detail: `${ageMin === null ? "no valid checkedAt" : `${ageMin} min old`} (must be < 60); ${u.remaining ?? "?"} left + ${u.extra_requests ?? 0} extra = ${avail} requests vs worst case ${t.worstCase}${i.usage.file ? `; ${i.usage.file}` : ""}`,
    });
  }

  c.push({ check: "SOLDGRAPH_API_KEY", status: i.apiKeyPresent ? "ok" : "fail", detail: i.apiKeyPresent ? "present (not shown)" : "not set" });

  const toSend = i.ledger.toSend;
  if (i.maxCredits === null) c.push({ check: "--max-credits", status: "fail", detail: `not given; needs ≥ ${i.ledger.spent + toSend} (ledger + worst case still to send) and ≤ ${SG_ACTIVE_CREDIT_CEILING}` });
  else {
    const okMax = i.maxCredits >= i.ledger.spent + toSend && i.maxCredits <= SG_ACTIVE_CREDIT_CEILING;
    c.push({ check: "--max-credits", status: okMax ? "ok" : "fail", detail: `${i.maxCredits} (needs ≥ ${i.ledger.spent + toSend}, ≤ ${SG_ACTIVE_CREDIT_CEILING})` });
  }

  if (i.sold) {
    const ready = i.sold.plan && i.sold.ledger;
    c.push({ check: "sold experiment (--sold)", status: ready ? "ok" : "warn", detail: `${i.sold.path}: plan ${i.sold.plan ? "yes" : "no"}, ledger ${i.sold.ledger ? "yes" : "no"}, judgements ${i.sold.judgements ?? "none yet"}` });
  } else c.push({ check: "sold experiment (--sold)", status: "warn", detail: "not given: active-analyse / active-calibrate can't compare with sold values" });

  // What active-run itself would refuse on, approval flags aside.
  const gate = runGateRefusals({
    execute: true, approvedBy: "Preflight", maxCredits: i.maxCredits, plannedWorstCase: t.worstCase, alreadySpent: i.ledger.spent,
    remainingWorstCase: toSend, usage: u, now: i.now, apiKeyPresent: i.apiKeyPresent, outInsideRepo: i.out.insideRepo, ceiling: SG_ACTIVE_CREDIT_CEILING,
  });
  return { checks: c, gate };
}

export function formatPreflight(r: { checks: PreflightCheck[]; gate: string[] }): string[] {
  const mark: Record<PreflightStatus, string> = { ok: "OK  ", warn: "WARN", fail: "FAIL" };
  const out = ["Preflight: Soldgraph active run (offline; nothing is sent or written)"];
  for (const c of r.checks) out.push(`  ${mark[c.status]} ${c.check}: ${c.detail}`);
  out.push(r.gate.length ? `active-run would refuse now (besides --execute / --approved-by):\n  - ${r.gate.join("\n  - ")}` : "active-run's gate passes, apart from --execute and --approved-by (the maintainer's).");
  return out;
}
