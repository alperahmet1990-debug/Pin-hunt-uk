import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { Writable } from "node:stream";
import express from "express";
import pino from "pino";
import pinoHttp from "pino-http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import realApp from "../app";
import { createEbayDeletionIntake, createEbayDeletionRouter } from "./ebay-deletion";
import {
  KID_RE,
  KeyFetchBudgetError,
  UnknownKeyError,
  createPublicKeyCache,
  parseSignatureHeader,
  type EbayPublicKey,
} from "../services/ebayAccountDeletion/signature";
import { createRateLimiter } from "../services/market/price-request/rate-limit";
import { FORMER_SELLER_LABEL, anonymisedUsername, findSellers, mentionsUsername, planSellerDeletion, processEbaySellerDeletionById, scrubEbayToken } from "../services/ebayAccountDeletion/purge";

// POST /api/ebay/account-deletion. eBay and Supabase are both faked: no network.

const KID = "kid-test-1";
const USERNAME = "pin_trader-uk";
const SELLER_ID = "11111111-2222-4333-8444-555555555555";
const OTHER_SELLER_ID = "99999999-2222-4333-8444-555555555555";

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  // eBay returns the PEM on one line; the verifier must cope.
  const pem = (publicKey.export({ type: "spki", format: "pem" }) as string).replace(/\n/g, "");
  return { privateKey, pem };
}
const signer = keyPair();
const otherSigner = keyPair();

function signatureHeader(raw: string, key: KeyObject = signer.privateKey, kid = KID): string {
  const signature = sign("sha1", Buffer.from(raw, "utf8"), key).toString("base64");
  return Buffer.from(JSON.stringify({ alg: "ecdsa", kid, signature, digest: "SHA1" })).toString("base64");
}

function notification(id: string, username: string | undefined = USERNAME) {
  return JSON.stringify({
    metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION", schemaVersion: "1.0", deprecated: false },
    notification: {
      notificationId: id,
      eventDate: "2026-12-11T10:00:00.000Z",
      publishDate: "2026-12-11T10:00:01.000Z",
      publishAttemptCount: 1,
      data: { ...(username ? { username } : {}), userId: "ebay-user-id-abc", eiasToken: "token-xyz" },
    },
  });
}

// ── A tiny in-memory Supabase: select/update with eq, ilike, or(ilike), limit ──
type Row = Record<string, unknown> & { id: string };
type Tables = Record<string, Row[]>;

function likeToRegExp(pattern: string): RegExp {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\" && i + 1 < pattern.length) out += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "%") out += "[\\s\\S]*";
    else if (c === "_") out += ".";
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

function fakeDb(tables: Tables) {
  const updates: Array<{ table: string; id: unknown; patch: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = [];
      let mode: "select" | "update" = "select";
      let patch: Record<string, unknown> = {};
      let limit = Infinity;
      let offset = 0;
      const run = () => {
        const rows = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
        if (mode === "select") return { data: rows.slice(offset, offset + limit).map((r) => ({ ...r })), error: null };
        for (const r of rows) {
          Object.assign(r, patch);
          updates.push({ table, id: r.id, patch });
        }
        return { data: null, error: null };
      };
      const chain: Record<string, unknown> = {
        select: () => { mode = "select"; return chain; },
        update: (p: Record<string, unknown>) => { mode = "update"; patch = p; return chain; },
        eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return chain; },
        ilike: (c: string, v: string) => { const re = likeToRegExp(v); preds.push((r) => typeof r[c] === "string" && re.test(r[c] as string)); return chain; },
        or: (expr: string) => {
          const parts = [...expr.matchAll(/(\w+)\.ilike\.("(?:[^"\\]|\\.)*")/g)].map((m) => [m[1], likeToRegExp(JSON.parse(m[2]) as string)] as const);
          preds.push((r) => parts.some(([c, re]) => typeof r[c] === "string" && re.test(r[c] as string)));
          return chain;
        },
        in: (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return chain; },
        order: () => chain,
        range: (from: number, to: number) => { offset = from; limit = to - from + 1; return chain; },
        limit: (n: number) => { limit = n; return chain; },
        then: (resolve: (v: unknown) => unknown) => resolve(run()),
      };
      return chain;
    },
  };
  return { client: client as unknown as SupabaseClient, updates };
}

function seed(): Tables {
  const seller = (id: string, username: string, display: string) => ({
    id, platform: "ebay", platform_username: username, display_name: display, attribution_text: null,
    allow_public_display: true, status: "active", sync_enabled: true, sold_sync_enabled: true,
    permission_evidence: `eBay message from ${username}, 2026-11-20`, permission_scope: null, notes: null,
    ebay_api_clearance_notes: null, soldgraph_clearance_notes: null, last_sync_error: null,
  });
  return {
    authorised_sellers: [seller(SELLER_ID, USERNAME, USERNAME), seller(OTHER_SELLER_ID, "other_seller", "Other Pins Ltd")],
    seller_items: [
      { id: "i1", seller_id: SELLER_ID, title: "Stitch LE 500", description_text: `Sold by ebay:${USERNAME}, ships daily.` },
      { id: "i2", seller_id: SELLER_ID, title: "Mickey OE", description_text: "No seller name here" },
      { id: "i3", seller_id: OTHER_SELLER_ID, title: "Goofy", description_text: `Bought from ebay:${USERNAME}` },
      { id: "i4", seller_id: SELLER_ID, title: USERNAME, description_text: null },
      // Free text: left alone, counted as a residual mention.
      { id: "i5", seller_id: SELLER_ID, title: "Donald", description_text: `Thanks for looking! ${USERNAME} ships daily.` },
    ],
    bulk_image_batches: [
      { id: "b1", title: `${USERNAME} · 2026-12-01 (3)`, supplier_name: USERNAME, permission_notes: `Authorised seller ebay:${USERNAME} (authorised_sellers ${SELLER_ID}). Evidence: x` },
      { id: "b2", title: "Other Pins Ltd · 2026-12-01", supplier_name: "Other Pins Ltd", permission_notes: `Authorised seller ebay:other_seller (authorised_sellers ${OTHER_SELLER_ID}). Evidence: y` },
    ],
    pin_submissions: [
      { id: "s1", source: "authorised_seller", seller_item_id: "i1", seller_photo_id: null, notes: `From authorised seller ${USERNAME} (ebay:${USERNAME}), listing 123: Stitch`, credit_text: USERNAME },
      { id: "s2", source: "authorised_seller", seller_item_id: "i3", seller_photo_id: null, notes: "From authorised seller Other Pins Ltd (ebay:other_seller), listing 9", credit_text: "Other Pins Ltd" },
      // Another seller's draft that names this username and shares the credit: not this seller's, never touched.
      { id: "s3", source: "authorised_seller", seller_item_id: "i3", seller_photo_id: null, notes: `From authorised seller ${USERNAME} (ebay:${USERNAME}), listing 7`, credit_text: USERNAME },
    ],
    seller_photos: [
      { id: "sp1", seller_id: SELLER_ID, bulk_item_id: null },
      { id: "sp2", seller_id: SELLER_ID, bulk_item_id: "bi1", bulk_batch_id: "b1" },
      { id: "sp9", seller_id: OTHER_SELLER_ID, bulk_item_id: null },
    ],
    bulk_image_items: [
      { id: "bi1", batch_id: "b1" },
      { id: "bi2", batch_id: "b1" },
      { id: "bi9", batch_id: "b2" },
    ],
    pin_images: [
      // This seller's photos: a draft photo, a matcher photo via seller_photos, one via its batch.
      { id: "p1", pin_id: "pin-1", source: "authorised_seller", source_record_id: "sp1", attribution_text: USERNAME },
      { id: "p4", pin_id: "pin-4", source: "pinhunt_bulk_upload", source_record_id: "bi1", attribution_text: USERNAME },
      { id: "p6", pin_id: "pin-6", source: "pinhunt_bulk_upload", source_record_id: "bi2", attribution_text: USERNAME },
      { id: "p2", pin_id: "pin-2", source: "pinhunt_bulk_upload", source_record_id: "bi9", attribution_text: "Other Pins Ltd" },
      { id: "p3", pin_id: "pin-3", source: "pin_and_pop", source_record_id: "x", attribution_text: null },
      // Same credit text, not this seller's photos: must never be relabelled.
      { id: "p5", pin_id: "pin-5", source: "collectible_pintrader", source_record_id: "sp1", attribution_text: USERNAME },
      { id: "p7", pin_id: "pin-7", source: "authorised_seller", source_record_id: "sp9", attribution_text: USERNAME },
      { id: "p8", pin_id: "pin-8", source: "pinhunt_bulk_upload", source_record_id: "bi9", attribution_text: USERNAME },
    ],
    pins: [{ id: "pin-1", name: "Stitch" }],
  };
}

function harness(
  tables: Tables,
  opts: { getKey?: (kid: string) => Promise<EbayPublicKey>; db?: () => SupabaseClient | null; limit?: number; plainParser?: boolean } = {},
) {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } });
  const db = fakeDb(tables);
  const fetcher = vi.fn(async (kid: string): Promise<EbayPublicKey> => {
    if (kid !== KID) throw new UnknownKeyError();
    return { algorithm: "ECDSA", digest: "SHA1", key: signer.pem };
  });
  const app = express();
  app.use(pinoHttp({ logger: pino({ level: "info" }, stream) }));
  // plainParser: an app that never kept the raw bytes (the verifier must not fall back to re-serialised JSON).
  if (opts.plainParser) app.use(express.json());
  else app.use(createEbayDeletionIntake(createRateLimiter(opts.limit ?? 1000, 60_000)));
  app.use(express.json({ limit: "20mb" }));
  app.use("/api", createEbayDeletionRouter({ getKey: opts.getKey ?? createPublicKeyCache(fetcher), db: opts.db ?? (() => db.client) }));
  const post = (raw: string, header?: string) => {
    const r = request(app).post("/api/ebay/account-deletion").set("Content-Type", "application/json");
    return (header ? r.set("X-EBAY-SIGNATURE", header) : r).send(raw);
  };
  return { app, post, lines, db, fetcher, tables };
}

describe("POST /api/ebay/account-deletion", () => {
  beforeEach(() => vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", ""));
  afterEach(() => vi.unstubAllEnvs());

  it("real app: missing signature → 412 and no work", async () => {
    const res = await request(realApp).post("/api/ebay/account-deletion").set("Content-Type", "application/json").send(notification("n0"));
    expect(res.status).toBe(412);
    expect(JSON.stringify(res.body)).not.toContain(USERNAME);
  });

  it("missing, malformed, wrong-key and tampered signatures → 412, nothing read or written", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed());
    const raw = notification("n1");
    expect((await h.post(raw)).status).toBe(412);
    expect((await h.post(raw, "not-base64-json")).status).toBe(412);
    expect((await h.post(raw, signatureHeader(raw, otherSigner.privateKey))).status).toBe(412);
    const tampered = notification("n1", "someone_else");
    expect((await h.post(tampered, signatureHeader(raw))).status).toBe(412);
    expect(h.db.updates).toEqual([]);
    expect(h.tables.authorised_sellers[0].platform_username).toBe(USERNAME);
  });

  it("unknown kid: 412, and repeats are answered from the negative cache (one fetch)", async () => {
    const h = harness(seed());
    const raw = notification("n2");
    for (let i = 0; i < 5; i++) {
      expect((await h.post(raw, signatureHeader(raw, signer.privateKey, "kid-unknown"))).status).toBe(412);
    }
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(h.db.updates).toEqual([]);
  });

  it("key lookup error (not 'unknown') → 500 so eBay retries", async () => {
    const h = harness(seed(), { getKey: async () => { throw new Error("network"); } });
    const raw = notification("n2b");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(500);
    expect(h.db.updates).toEqual([]);
  });

  it("cheap gates run before any key lookup", async () => {
    const h = harness(seed());
    const raw = notification("n2c");
    const header = (o: Record<string, unknown>) => Buffer.from(JSON.stringify({ alg: "ecdsa", kid: "kid-x", signature: "AAAA", digest: "SHA1", ...o })).toString("base64");
    expect((await h.post(raw, header({ alg: "rsa" }))).status).toBe(412);
    expect((await h.post(raw, header({ digest: "MD5" }))).status).toBe(412);
    expect((await h.post(raw, header({ signature: "A".repeat(1000) }))).status).toBe(412);
    expect((await h.post("", header({}))).status).toBe(412);
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it("raw bytes absent: 412 without a key lookup or any work (no re-serialised fallback)", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed(), { plainParser: true });
    const raw = notification("n2d");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(412);
    expect(h.fetcher).not.toHaveBeenCalled();
    expect(h.db.updates).toEqual([]);
  });

  it("valid signature over re-ordered JSON is rejected (exact bytes only)", async () => {
    const h = harness(seed());
    const raw = notification("n2e", "nobody_we_know");
    const reordered = JSON.stringify(JSON.parse(raw), null, 2);
    expect((await h.post(reordered, signatureHeader(raw))).status).toBe(412);
  });

  it("unverified notices: only the reason and kid are logged, nothing from the body", async () => {
    const h = harness(seed());
    const raw = notification("n-secret-id");
    expect((await h.post(raw, signatureHeader(raw, otherSigner.privateKey))).status).toBe(412);
    const entry = h.lines.map((l) => JSON.parse(l)).find((l) => l.reason);
    expect(entry).toMatchObject({ reason: "bad_signature", kid: KID });
    expect(entry).not.toHaveProperty("topic");
    expect(entry).not.toHaveProperty("notificationId");
    expect(entry).not.toHaveProperty("eventDate");
    const all = h.lines.join("\n");
    expect(all).not.toContain("n-secret-id");
    expect(all).not.toContain("2026-12-11T10:00:00");
  });

  it("key digest differs from the header digest → 412", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed(), { getKey: async () => ({ algorithm: "ECDSA", digest: "SHA256", key: signer.pem }) });
    const raw = notification("n2h");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(412);
    expect(h.db.updates).toEqual([]);
    expect(h.lines.map((l) => JSON.parse(l)).find((l) => l.reason)).toMatchObject({ reason: "digest_mismatch" });
  });

  it("database not configured → 500, nothing processed", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed(), { db: () => null });
    const raw = notification("n2f");
    const res = await h.post(raw, signatureHeader(raw));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Temporarily unavailable" });
    expect(h.tables.authorised_sellers[0].platform_username).toBe(USERNAME);
    expect(h.lines.join("\n")).not.toContain(USERNAME);
  });

  it("body over 64 KB → 413 before any key lookup", async () => {
    const h = harness(seed());
    const raw = JSON.stringify({ metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION" }, pad: "x".repeat(70 * 1024) });
    const res = await h.post(raw, signatureHeader(raw));
    expect(res.status).toBe(413);
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it("per-IP rate limit → 429 before any key lookup", async () => {
    const h = harness(seed(), { limit: 2 });
    const raw = notification("n2g", "nobody_we_know");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    const res = await h.post(raw, signatureHeader(raw));
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(h.fetcher).toHaveBeenCalledTimes(1);
  });

  it("real app: 64 KB limit on this route only; other routes keep the 20 MB limit", async () => {
    const big = JSON.stringify({ pad: "x".repeat(1024 * 1024) });
    const ebay = await request(realApp).post("/api/ebay/account-deletion").set("Content-Type", "application/json").send(big);
    expect(ebay.status).toBe(413);
    const other = await request(realApp).post("/api/not-a-route").set("Content-Type", "application/json").send(big);
    expect(other.status).not.toBe(413);
    const huge = JSON.stringify({ pad: "x".repeat(21 * 1024 * 1024) });
    const tooBig = await request(realApp).post("/api/not-a-route").set("Content-Type", "application/json").send(huge);
    expect(tooBig.status).toBe(413);
  });

  it("valid signature: key fetched once per kid and cached", async () => {
    const h = harness(seed());
    for (const id of ["n3", "n4", "n5"]) {
      const raw = notification(id, "nobody_we_know");
      expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    }
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(h.fetcher).toHaveBeenCalledWith(KID);
  });

  it("flag off: dry run counts matches, changes nothing, never logs the username or user id", async () => {
    const h = harness(seed());
    const before = JSON.stringify(h.tables);
    const raw = notification("n6");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    expect(h.db.updates).toEqual([]);
    expect(JSON.stringify(h.tables)).toBe(before);
    const log = h.lines.map((l) => JSON.parse(l)).find((l) => l.notificationId === "n6" && l.counts);
    expect(log).toMatchObject({
      dryRun: true, matched: true, sellerIds: [SELLER_ID],
      counts: { sellers: 1, sellerItems: 2, bulkBatches: 1, pinSubmissions: 1, pinImageCredits: 3, residualMentions: 2 },
    });
    const all = h.lines.join("\n");
    expect(all).not.toContain(USERNAME);
    expect(all).not.toContain("ebay-user-id-abc");
    expect(all).not.toContain("token-xyz");
  });

  it("flag on: anonymises only the matched seller's identifiers; pins and other sellers untouched", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed());
    const unrelated = () => JSON.stringify({
      other: h.tables.authorised_sellers[1], i2: h.tables.seller_items[1], i3: h.tables.seller_items[2], i5: h.tables.seller_items[4],
      b2: h.tables.bulk_image_batches[1], s2: h.tables.pin_submissions[1], s3: h.tables.pin_submissions[2], pins: h.tables.pins,
      images: h.tables.pin_images.filter((i) => !["p1", "p4", "p6"].includes(i.id)),
    });
    const untouched = unrelated();
    const raw = notification("n7");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);

    const seller = h.tables.authorised_sellers[0];
    expect(seller.platform_username).toBe(anonymisedUsername(SELLER_ID));
    expect(seller.display_name).toBe(FORMER_SELLER_LABEL);
    expect(seller).toMatchObject({ status: "suspended", sync_enabled: false, sold_sync_enabled: false });
    // Free text on the seller row is not rewritten (counted as a residual mention instead).
    expect(seller.permission_evidence).toBe(`eBay message from ${USERNAME}, 2026-11-20`);
    expect(String(seller.notes)).toContain("eBay account deletion notice processed");
    expect(h.tables.seller_items[0].description_text).toBe(`Sold by ${FORMER_SELLER_LABEL}, ships daily.`);
    expect(h.tables.seller_items[0].title).toBe("Stitch LE 500");
    expect(h.tables.seller_items[3].title).toBe(FORMER_SELLER_LABEL); // whole value was the username
    expect(h.tables.bulk_image_batches[0].title).toBe(`${FORMER_SELLER_LABEL} · 2026-12-01 (3)`);
    expect(h.tables.bulk_image_batches[0]).toMatchObject({ supplier_name: FORMER_SELLER_LABEL });
    expect(String(h.tables.bulk_image_batches[0].permission_notes)).toContain(`authorised_sellers ${SELLER_ID}`);
    expect(h.tables.pin_submissions[0].notes).toBe(`From authorised seller ${FORMER_SELLER_LABEL} (${FORMER_SELLER_LABEL}), listing 123: Stitch`);
    expect(h.tables.pin_submissions[0].credit_text).toBe(FORMER_SELLER_LABEL);
    const image = (id: string) => h.tables.pin_images.find((i) => i.id === id)!;
    for (const id of ["p1", "p4", "p6"]) expect(image(id).attribution_text).toBe(FORMER_SELLER_LABEL);
    // An unrelated image with an identical credit string is unchanged.
    for (const id of ["p5", "p7", "p8"]) expect(image(id).attribution_text).toBe(USERNAME);

    // Rows were updated, never deleted; nothing outside the matched seller changed.
    expect(h.tables.seller_items).toHaveLength(5);
    expect(h.tables.pin_images).toHaveLength(8);
    expect(unrelated()).toBe(untouched);
    expect(new Set(h.db.updates.map((u) => u.id))).toEqual(new Set([SELLER_ID, "i1", "i4", "b1", "s1", "p1", "p4", "p6"]));
    expect(h.lines.join("\n")).not.toContain(USERNAME);
  });

  it("idempotent: the same notification again (and a fresh process) changes nothing more", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed());
    const raw = notification("n8");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    const after = JSON.stringify(h.tables);
    const updates = h.db.updates.length;
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    expect(h.db.updates.length).toBe(updates);

    // A new process (no in-memory record) also finds nothing left to change.
    const h2 = harness(JSON.parse(after) as Tables);
    expect((await h2.post(raw, signatureHeader(raw))).status).toBe(204);
    expect(h2.db.updates).toEqual([]);
    expect(JSON.stringify(h2.tables)).toBe(after);
  });

  it("username match is case-insensitive; a notice with only a user id matches nothing", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed());
    const idOnly = notification("n9", "");
    expect((await h.post(idOnly, signatureHeader(idOnly))).status).toBe(204);
    expect(h.db.updates).toEqual([]);
    const upper = notification("n10", USERNAME.toUpperCase());
    expect((await h.post(upper, signatureHeader(upper))).status).toBe(204);
    expect(h.tables.authorised_sellers[0].platform_username).toBe(anonymisedUsername(SELLER_ID));
  });

  it("seller_items: only the matched seller's rows; %, _ and , in the username don't widen the match", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const odd = "pin%_,uk";
    const tables = seed();
    tables.authorised_sellers[0].platform_username = odd;
    tables.authorised_sellers[0].display_name = "Odd Pins";
    tables.seller_items = [
      { id: "o1", seller_id: SELLER_ID, title: "Stitch", description_text: `Ships via ebay:${odd} daily` },
      { id: "o2", seller_id: SELLER_ID, title: "Mickey", description_text: "Ships via ebay:pinAB,uk daily" },
      { id: "o3", seller_id: SELLER_ID, title: "Goofy", description_text: "Ships via ebay:pin%_uk daily, or ebay:pin,uk" },
      { id: "o4", seller_id: OTHER_SELLER_ID, title: "Donald", description_text: `Bought from ebay:${odd}` },
      { id: "o5", seller_id: OTHER_SELLER_ID, title: odd, description_text: null },
    ];
    const before = JSON.stringify(tables.seller_items.filter((r) => r.id !== "o1"));
    const h = harness(tables);
    const raw = notification("n12", odd);
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    expect(h.tables.seller_items[0].description_text).toBe(`Ships via ${FORMER_SELLER_LABEL} daily`);
    expect(JSON.stringify(h.tables.seller_items.filter((r) => r.id !== "o1"))).toBe(before);
    expect(h.db.updates.filter((u) => u.table === "seller_items").map((u) => u.id)).toEqual(["o1"]);
  });

  it("seller `pin`: other sellers' `ebay:pin-uk` / `ebay:pin_trader` rows and look-alike text are untouched", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const PIN = "aaaaaaaa-2222-4333-8444-555555555555";
    const UK = "bbbbbbbb-2222-4333-8444-555555555555";
    const TRADER = "cccccccc-2222-4333-8444-555555555555";
    const base = seed().authorised_sellers[0];
    const seller = (id: string, username: string) => ({ ...base, id, platform_username: username, display_name: username, permission_evidence: "eBay message" });
    const tables: Tables = {
      authorised_sellers: [seller(PIN, "pin"), seller(UK, "pin-uk"), seller(TRADER, "pin_trader")],
      seller_items: [
        { id: "x1", seller_id: PIN, title: "pin", description_text: "ebay:pin ships; also see ebay:pin-uk and ebay:pin_trader, ebay:pin.x, ebay:pin*" },
        { id: "x2", seller_id: UK, title: "pin-uk", description_text: "ebay:pin-uk" },
        { id: "x3", seller_id: TRADER, title: "pin_trader", description_text: "ebay:pin_trader" },
      ],
      seller_photos: [], bulk_image_items: [], pin_images: [],
      bulk_image_batches: [
        { id: "y2", title: "pin-uk · 2026-12-01 (2)", supplier_name: "pin-uk", permission_notes: `Authorised seller ebay:pin-uk (authorised_sellers ${UK}). Evidence: x` },
        { id: "y3", title: "pin_trader · 2026-12-01 (2)", supplier_name: "pin_trader", permission_notes: `Authorised seller ebay:pin_trader (authorised_sellers ${TRADER}). Evidence: x` },
      ],
      pin_submissions: [
        { id: "z1", source: "authorised_seller", seller_item_id: "x1", seller_photo_id: null, notes: "From authorised seller pin (ebay:pin), listing 1", credit_text: "pin" },
        { id: "z2", source: "authorised_seller", seller_item_id: "x2", seller_photo_id: null, notes: "From authorised seller pin-uk (ebay:pin-uk), listing 2", credit_text: "pin-uk" },
        { id: "z3", source: "authorised_seller", seller_item_id: "x3", seller_photo_id: null, notes: "From authorised seller pin_trader (ebay:pin_trader), listing 3", credit_text: "pin_trader" },
      ],
    };
    const others = (t: Tables) => JSON.stringify({
      sellers: t.authorised_sellers.slice(1), items: t.seller_items.slice(1), batches: t.bulk_image_batches, subs: t.pin_submissions.slice(1),
    });
    const before = others(tables);
    const h = harness(tables);
    const raw = notification("n13", "pin");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    expect(others(h.tables)).toBe(before);
    const L = FORMER_SELLER_LABEL;
    expect(h.tables.seller_items[0]).toMatchObject({
      title: L,
      description_text: `${L} ships; also see ebay:pin-uk and ebay:pin_trader, ebay:pin.x, ebay:pin*`,
    });
    expect(h.tables.pin_submissions[0]).toMatchObject({ notes: `From authorised seller ${L} (${L}), listing 1`, credit_text: L });
    expect(new Set(h.db.updates.map((u) => u.id))).toEqual(new Set([PIN, "x1", "z1"]));
  });

  it("seller `pins`: ordinary words like \"Disney pins\" are never rewritten; exact-equal fields are", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const tables = seed();
    tables.authorised_sellers[0].platform_username = "pins";
    tables.authorised_sellers[0].display_name = "pins";
    tables.authorised_sellers[0].attribution_text = "Pins";
    tables.seller_items = [
      { id: "w1", seller_id: SELLER_ID, title: "Disney pins", description_text: "Two pins, Disney pins set" },
      { id: "w2", seller_id: SELLER_ID, title: "PINS", description_text: "pins" },
    ];
    tables.bulk_image_batches = [{ id: "b1", title: "pins · Disney pins (2)", supplier_name: "pins", permission_notes: `Authorised seller ebay:pins (authorised_sellers ${SELLER_ID}). Evidence: Disney pins` }];
    tables.pin_submissions = [];
    tables.pin_images = [{ id: "p1", pin_id: "pin-1", source: "authorised_seller", source_record_id: "sp1", attribution_text: "Pins" }];
    const h = harness(tables);
    const raw = notification("n14", "pins");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    const L = FORMER_SELLER_LABEL;
    expect(h.tables.seller_items[0]).toMatchObject({ title: "Disney pins", description_text: "Two pins, Disney pins set" });
    expect(h.tables.seller_items[1]).toMatchObject({ title: L, description_text: L });
    expect(h.tables.bulk_image_batches[0]).toMatchObject({
      title: `${L} · Disney pins (2)`, supplier_name: L,
      permission_notes: `Authorised seller ${L} (authorised_sellers ${SELLER_ID}). Evidence: Disney pins`,
    });
    expect(h.tables.pin_images[0].attribution_text).toBe(L); // credit equal to the old credit
    expect(h.tables.authorised_sellers[0]).toMatchObject({ display_name: L, attribution_text: L });
  });

  it("selection equals change: every planned row is changed, nothing else is updated", async () => {
    const tables = seed();
    const { client, updates } = fakeDb(tables);
    const [seller] = await findSellers(client, USERNAME);
    const plan = await planSellerDeletion(client, seller, USERNAME);
    for (const c of plan.changes) {
      const row = tables[c.table].find((r) => r.id === c.id)!;
      // Each planned patch really changes the row.
      expect(Object.entries(c.patch).some(([k, v]) => row[k] !== v)).toBe(true);
    }
    expect(updates).toEqual([]);
    const result = await processEbaySellerDeletionById(client, SELLER_ID, { dryRun: false });
    expect(result.sellerIds).toEqual([SELLER_ID]);
    const changed = new Set(updates.filter((u) => u.table !== "authorised_sellers").map((u) => `${u.table}:${u.id}`));
    expect(changed).toEqual(new Set(plan.changes.map((c) => `${c.table}:${c.id}`)));
    // Replaying an anonymised seller does nothing.
    const again = await processEbaySellerDeletionById(client, SELLER_ID, { dryRun: false });
    expect(again.sellerIds).toEqual([]);
  });

  it("other topics are acknowledged and ignored", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed());
    const raw = JSON.stringify({ metadata: { topic: "SOMETHING_ELSE" }, notification: { notificationId: "n11", data: { username: USERNAME } } });
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);
    expect(h.db.updates).toEqual([]);
  });

  it("GET challenge still works", async () => {
    vi.stubEnv("EBAY_DELETION_VERIFICATION_TOKEN", "t".repeat(40));
    vi.stubEnv("EBAY_DELETION_ENDPOINT_URL", "https://example.test/api/ebay/account-deletion");
    const res = await request(realApp).get("/api/ebay/account-deletion?challenge_code=abc");
    expect(res.status).toBe(200);
    expect(res.body.challengeResponse).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("helpers", () => {
  it("parseSignatureHeader rejects junk and accepts eBay's shape", () => {
    expect(parseSignatureHeader(undefined)).toBeNull();
    expect(parseSignatureHeader("%%%")).toBeNull();
    expect(parseSignatureHeader(Buffer.from(JSON.stringify({ alg: "ecdsa", kid: "../x", signature: "a", digest: "SHA1" })).toString("base64"))).toBeNull();
    expect(parseSignatureHeader(signatureHeader("{}"))).toMatchObject({ alg: "ecdsa", kid: KID, digest: "SHA1" });
  });

  it("scrubEbayToken: whole eBay-username tokens only (letters, digits, . _ - * are not boundaries)", () => {
    const L = FORMER_SELLER_LABEL;
    expect(scrubEbayToken("(ebay:pin), ebay:PIN; ebay:pin", "pin")).toBe(`(${L}), ${L}; ${L}`);
    for (const t of ["ebay:pin-uk", "ebay:pin_trader", "ebay:pin.x", "ebay:pin*", "ebay:pinX", "xebay:pin", "pin"]) {
      expect(scrubEbayToken(t, "pin")).toBe(t);
    }
    expect(scrubEbayToken("seller ebay:pin.trader-uk, ok", "pin.trader-uk")).toBe(`seller ${L}, ok`);
    // "." can be part of a username, so a trailing full stop is not a boundary.
    expect(scrubEbayToken("ebay:pin.trader-uk.", "pin.trader-uk")).toBe("ebay:pin.trader-uk.");
    expect(scrubEbayToken("ebay:pinXtrader-uk", "pin.trader-uk")).toBe("ebay:pinXtrader-uk");
  });

  it("mentionsUsername uses the same eBay-username boundaries", () => {
    expect(mentionsUsername("Disney pins", "pins")).toBe(true);
    expect(mentionsUsername("pins-uk pins_x pins.x xpins", "pins")).toBe(false);
  });

  it("KID_RE: UUID-like kids only", () => {
    expect(KID_RE.test("1b2c3d4e-0000-4000-8000-123456789abc")).toBe(true);
    expect(KID_RE.test(KID)).toBe(true);
    for (const k of ["", "short", "../etc/passwd", "a".repeat(65), "-leading-dash", "has.dots.in.it", "has space here"]) expect(KID_RE.test(k)).toBe(false);
  });
});

describe("createPublicKeyCache", () => {
  const good: EbayPublicKey = { algorithm: "ECDSA", digest: "SHA1", key: "pem" };

  it("caches unknown kids for the negative TTL, then asks again", async () => {
    let t = 0;
    const fetcher = vi.fn(async (): Promise<EbayPublicKey> => { throw new UnknownKeyError(); });
    const get = createPublicKeyCache(fetcher, { negativeTtlMs: 5 * 60_000, now: () => t });
    for (let i = 0; i < 5; i++) await expect(get("bad")).rejects.toBeInstanceOf(UnknownKeyError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    t += 5 * 60_000 + 1;
    await expect(get("bad")).rejects.toBeInstanceOf(UnknownKeyError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not cache other failures", async () => {
    const fetcher = vi.fn(async (): Promise<EbayPublicKey> => { throw new Error("HTTP 503"); });
    const get = createPublicKeyCache(fetcher);
    await expect(get("k")).rejects.toThrow();
    await expect(get("k")).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("concurrent lookups of one kid share one fetch", async () => {
    let release: (v: EbayPublicKey) => void = () => {};
    const fetcher = vi.fn(() => new Promise<EbayPublicKey>((r) => { release = r; }));
    const get = createPublicKeyCache(fetcher);
    const all = Promise.all([get("k"), get("k"), get("k")]);
    release(good);
    expect(await all).toEqual([good, good, good]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("global fetch budget: past the cap no further fetches until the window moves", async () => {
    let t = 0;
    const fetcher = vi.fn(async (): Promise<EbayPublicKey> => { throw new UnknownKeyError(); });
    const get = createPublicKeyCache(fetcher, { maxFetchesPerWindow: 3, windowMs: 60_000, now: () => t });
    for (const kid of ["a", "b", "c"]) await expect(get(kid)).rejects.toBeInstanceOf(UnknownKeyError);
    for (const kid of ["d", "e", "f", "g"]) await expect(get(kid)).rejects.toBeInstanceOf(KeyFetchBudgetError);
    expect(fetcher).toHaveBeenCalledTimes(3);
    t += 60_001;
    await expect(get("d")).rejects.toBeInstanceOf(UnknownKeyError);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("budget exhausted on the route → 500 (eBay retries), eBay not called", async () => {
    const fetcher = vi.fn(async (): Promise<EbayPublicKey> => { throw new UnknownKeyError(); });
    const getKey = createPublicKeyCache(fetcher, { maxFetchesPerWindow: 1 });
    const app = express();
    app.use(pinoHttp({ logger: pino({ level: "silent" }) }));
    app.use(createEbayDeletionIntake(createRateLimiter(1000, 60_000)));
    app.use("/api", createEbayDeletionRouter({ getKey, db: () => null }));
    const raw = notification("b1");
    const post = (kid: string) =>
      request(app).post("/api/ebay/account-deletion").set("Content-Type", "application/json").set("X-EBAY-SIGNATURE", signatureHeader(raw, signer.privateKey, kid)).send(raw);
    expect((await post("kid-aaaa1")).status).toBe(412);
    expect((await post("kid-bbbb2")).status).toBe(500);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("serves a stale key while one background refresh runs", async () => {
    let t = 0;
    let release: (v: EbayPublicKey) => void = () => {};
    const fresh: EbayPublicKey = { ...good, key: "pem-2" };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(good)
      .mockImplementationOnce(() => new Promise<EbayPublicKey>((r) => { release = r; }));
    const get = createPublicKeyCache(fetcher, { ttlMs: 1000, now: () => t });
    expect(await get("k")).toBe(good);
    t = 5000; // stale
    expect(await get("k")).toBe(good);
    expect(await get("k")).toBe(good);
    expect(fetcher).toHaveBeenCalledTimes(2);
    release(fresh);
    await new Promise((r) => setTimeout(r, 0));
    expect(await get("k")).toBe(fresh);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("random kids can't spend the budget for refreshing known kids", async () => {
    let t = 0;
    const fetcher = vi.fn(async (kid: string): Promise<EbayPublicKey> => {
      if (kid === "real") return good;
      throw new UnknownKeyError();
    });
    const get = createPublicKeyCache(fetcher, { ttlMs: 1000, maxStaleMs: 1000, maxFetchesPerWindow: 2, maxRefreshesPerWindow: 2, windowMs: 60_000, now: () => t });
    expect(await get("real")).toBe(good); // spends 1 of the unknown-kid budget (never seen before)
    t = 10_000; // past TTL and max staleness: a blocking refresh is needed
    await expect(get("r1")).rejects.toBeInstanceOf(UnknownKeyError);
    for (const kid of ["r2", "r3", "r4"]) await expect(get(kid)).rejects.toBeInstanceOf(KeyFetchBudgetError);
    // The known kid still refreshes from its own budget.
    expect(await get("real")).toBe(good);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(["real", "r1", "real"]);
  });

  it("random kids from one IP can't block a first-seen real kid from another IP", async () => {
    const fetcher = vi.fn(async (kid: string): Promise<EbayPublicKey> => {
      if (kid === KID) return { algorithm: "ECDSA", digest: "SHA1", key: signer.pem };
      throw new UnknownKeyError();
    });
    const getKey = createPublicKeyCache(fetcher, { maxFetchesPerWindow: 5, maxFetchesPerClientPerWindow: 3 });
    const app = express();
    app.use(pinoHttp({ logger: pino({ level: "silent" }) }));
    app.use(createEbayDeletionIntake(createRateLimiter(1000, 60_000)));
    app.use("/api", createEbayDeletionRouter({ getKey, db: () => null }));
    const raw = notification("ip1", "");
    const post = (ip: string, kid: string) =>
      request(app).post("/api/ebay/account-deletion").set("Content-Type", "application/json").set("X-Forwarded-For", ip)
        .set("X-EBAY-SIGNATURE", signatureHeader(raw, signer.privateKey, kid)).send(raw);
    for (let i = 0; i < 10; i++) await post("203.0.113.7", `random-kid-${i}`);
    expect(fetcher).toHaveBeenCalledTimes(3); // that IP's own sub-budget
    expect((await post("198.51.100.2", KID)).status).toBe(204);
    expect(fetcher).toHaveBeenLastCalledWith(KID);
  });

  it("configured known kids use the refresh budget, even with the unknown-kid budget spent", async () => {
    const fetcher = vi.fn(async (kid: string): Promise<EbayPublicKey> => {
      if (kid === KID) return good;
      throw new UnknownKeyError();
    });
    const get = createPublicKeyCache(fetcher, { maxFetchesPerWindow: 2, maxFetchesPerClientPerWindow: 1, knownKids: [KID, "../bad"] });
    for (const ip of ["a", "b"]) await expect(get(`random-kid-${ip}`, ip)).rejects.toBeInstanceOf(UnknownKeyError);
    await expect(get("random-kid-c", "c")).rejects.toBeInstanceOf(KeyFetchBudgetError);
    expect(await get(KID, "d")).toBe(good);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("caps the number of cached kids", async () => {
    const fetcher = vi.fn(async (): Promise<EbayPublicKey> => good);
    const get = createPublicKeyCache(fetcher, { maxEntries: 2, maxFetchesPerWindow: 100, maxFetchesPerClientPerWindow: 100 });
    await get("a"); await get("b"); await get("c");
    await get("c"); await get("b");
    expect(fetcher).toHaveBeenCalledTimes(3);
    await get("a"); // evicted
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});
