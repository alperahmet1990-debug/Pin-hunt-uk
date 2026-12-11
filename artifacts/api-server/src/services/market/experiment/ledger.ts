/**
 * Crash-safe spend ledger for the valuation experiment (#1118, maintainer
 * decision 2). One append-only JSON-lines file in --out, fsync'd after every
 * line:
 *
 *   intent  written BEFORE a request is sent: call key, scenarios, pins,
 *           market, query, count, page and the Idempotency-Key it will use.
 *   done    written after: the result (rows, request ids) and the credits the
 *           client counted.
 *
 * On restart:
 *   - a call with an ok done entry is never sent again;
 *   - an intent with no done entry is SPENT (1 credit against --max-credits)
 *     and is not re-sent, unless --retry-unconfirmed, which re-sends it under
 *     the same Idempotency-Key (Soldgraph deduplicates retries by that key);
 *   - a done entry that failed may be tried again, as a new intent with a new
 *     key; its own credits stay counted.
 * Credits are cumulative across every run that used the same --out.
 *
 * A torn last line (a crash mid-write) is dropped: an intent is fsync'd
 * before the request goes out, so a torn intent was never sent, and a torn
 * done leaves its intent unconfirmed (counted as spent).
 */
import fs from "node:fs";
import path from "node:path";
import type { ExperimentCountry, Scenario } from "./core";
import type { CallResult } from "./runner";

export interface LedgerIntent {
  type: "intent";
  at: string;
  key: string;
  scenarios: Scenario[];
  pinhuntIds: string[];
  country: ExperimentCountry;
  /** Soldgraph route when not the eBay sold route. */
  route?: string;
  q: string;
  count: 200 | null;
  page: 1;
  idempotencyKey: string;
  /** True when this re-sends an unconfirmed intent under the same key. */
  retry?: boolean;
}

export interface LedgerDone {
  type: "done";
  at: string;
  key: string;
  idempotencyKey: string;
  credits: number;
  result: CallResult;
}

export type LedgerEntry = LedgerIntent | LedgerDone;

export interface LedgerState {
  /** Credits spent: each attempt's done credits, or 1 while it has no done entry. */
  spent: number;
  /** Per call key: the ok result, else the latest failed one. */
  results: Map<string, CallResult>;
  /** Per call key with no ok result: an intent with no done entry (the latest). */
  unconfirmed: Map<string, LedgerIntent>;
  attempts: number;
}

/** Fold ledger entries into the state a run resumes from. */
export function ledgerState(entries: readonly LedgerEntry[]): LedgerState {
  const intents = new Map<string, LedgerIntent>();
  const done = new Map<string, LedgerDone>();
  for (const e of entries) {
    if (e.type === "intent") {
      if (!intents.has(e.idempotencyKey)) intents.set(e.idempotencyKey, e);
    } else done.set(e.idempotencyKey, e);
  }
  let spent = 0;
  const results = new Map<string, CallResult>();
  const unconfirmed = new Map<string, LedgerIntent>();
  for (const [idem, intent] of intents) {
    const d = done.get(idem);
    spent += d ? d.credits : 1;
    if (!d) {
      unconfirmed.set(intent.key, intent);
      continue;
    }
    const prev = results.get(intent.key);
    if (!prev || !prev.ok || d.result.ok) results.set(intent.key, d.result);
  }
  for (const [key, r] of results) if (r.ok) unconfirmed.delete(key);
  return { spent, results, unconfirmed, attempts: intents.size };
}

export interface Ledger {
  readonly state: LedgerState;
  /** Durably records the intent (fsync) before returning. */
  intent(e: Omit<LedgerIntent, "type" | "at">, at: number): void;
  done(e: Omit<LedgerDone, "type" | "at">, at: number): void;
}

/** Parses ledger text; a torn (unparsable) LAST line is dropped, any other bad line throws. */
export function parseLedger(text: string): LedgerEntry[] {
  const lines = text.split("\n");
  const out: LedgerEntry[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    try {
      out.push(JSON.parse(line) as LedgerEntry);
    } catch {
      const isLast = lines.slice(i + 1).every(l => !l.trim());
      if (!isLast) throw new Error(`ledger line ${i + 1} is corrupt; not resuming (inspect the file by hand)`);
    }
  });
  return out;
}

/** In-memory ledger (tests). */
export class MemoryLedger implements Ledger {
  readonly entries: LedgerEntry[];
  state: LedgerState;
  constructor(entries: LedgerEntry[] = []) {
    this.entries = [...entries];
    this.state = ledgerState(this.entries);
  }
  intent(e: Omit<LedgerIntent, "type" | "at">, at: number): void {
    this.push({ type: "intent", at: new Date(at).toISOString(), ...e });
  }
  done(e: Omit<LedgerDone, "type" | "at">, at: number): void {
    this.push({ type: "done", at: new Date(at).toISOString(), ...e });
  }
  protected push(entry: LedgerEntry): void {
    this.entries.push(entry);
    this.state = ledgerState(this.entries);
  }
}

/** File ledger: every line appended with fsync before the call returns. */
export class FileLedger extends MemoryLedger {
  constructor(private readonly file: string) {
    const exists = fs.existsSync(file);
    const text = exists ? fs.readFileSync(file, "utf8") : "";
    super(parseLedger(text));
    if (exists && text.length > 0 && !text.endsWith("\n")) {
      // Cut a torn last line (it was never a complete entry) so the next entry starts cleanly.
      const buf = fs.readFileSync(file);
      fs.truncateSync(file, buf.lastIndexOf(0x0a) + 1);
      this.appendRaw("");
    }
  }
  protected override push(entry: LedgerEntry): void {
    this.appendRaw(JSON.stringify(entry) + "\n");
    super.push(entry);
  }
  private appendRaw(text: string): void {
    appendDurable(this.file, text);
  }
}

/**
 * Append `text` to `file` (created 0600) and fsync it, plus the directory
 * entry when the file is new. Shared with the active-listing ledger.
 */
export function appendDurable(file: string, text: string): void {
  const created = !fs.existsSync(file);
  const fd = fs.openSync(file, "a", 0o600);
  try {
    if (text) fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (created) {
    // Persist the new file's directory entry too.
    try {
      const dfd = fs.openSync(path.dirname(file), "r");
      try {
        fs.fsyncSync(dfd);
      } finally {
        fs.closeSync(dfd);
      }
    } catch {
      // Some platforms cannot fsync a directory; the file itself is fsync'd.
    }
  }
}
