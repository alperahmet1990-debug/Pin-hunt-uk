import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { Writable } from "node:stream";
import express from "express";
import pino from "pino";
import pinoHttp from "pino-http";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import realApp from "../app";
import { captureEbayRawBody, createEbayDeletionRouter } from "./ebay-deletion";
import { createPublicKeyCache, parseSignatureHeader, type EbayPublicKey } from "../services/ebayAccountDeletion/signature";
import { FORMER_SELLER_LABEL, anonymisedUsername, scrubText } from "../services/ebayAccountDeletion/purge";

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
      const run = () => {
        const rows = (tables[table] ?? []).filter((r) => preds.every((p) => p(r)));
        if (mode === "select") return { data: rows.slice(0, limit).map((r) => ({ ...r })), error: null };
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
      { id: "i1", seller_id: SELLER_ID, title: "Stitch LE 500", description_text: `Thanks for looking! ${USERNAME} ships daily.` },
      { id: "i2", seller_id: SELLER_ID, title: "Mickey OE", description_text: "No seller name here" },
      { id: "i3", seller_id: OTHER_SELLER_ID, title: "Goofy", description_text: `Bought from ${USERNAME}` },
    ],
    bulk_image_batches: [
      { id: "b1", title: `${USERNAME} · 2026-12-01 (3)`, supplier_name: USERNAME, permission_notes: `Authorised seller ebay:${USERNAME} (authorised_sellers ${SELLER_ID}). Evidence: x` },
      { id: "b2", title: "Other Pins Ltd · 2026-12-01", supplier_name: "Other Pins Ltd", permission_notes: `Authorised seller ebay:other_seller (authorised_sellers ${OTHER_SELLER_ID}). Evidence: y` },
    ],
    pin_submissions: [
      { id: "s1", source: "authorised_seller", notes: `From authorised seller ${USERNAME} (ebay:${USERNAME}), listing 123: Stitch`, credit_text: USERNAME },
      { id: "s2", source: "authorised_seller", notes: "From authorised seller Other Pins Ltd (ebay:other_seller), listing 9", credit_text: "Other Pins Ltd" },
    ],
    pin_images: [
      { id: "p1", pin_id: "pin-1", attribution_text: USERNAME },
      { id: "p2", pin_id: "pin-2", attribution_text: "Other Pins Ltd" },
      { id: "p3", pin_id: "pin-3", attribution_text: null },
    ],
    pins: [{ id: "pin-1", name: "Stitch" }],
  };
}

function harness(tables: Tables, getKey?: (kid: string) => Promise<EbayPublicKey>) {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _enc, cb) { lines.push(String(chunk)); cb(); } });
  const db = fakeDb(tables);
  const fetcher = vi.fn(async (kid: string): Promise<EbayPublicKey> => {
    if (kid !== KID) throw new Error("unknown kid");
    return { algorithm: "ECDSA", digest: "SHA1", key: signer.pem };
  });
  const app = express();
  app.use(pinoHttp({ logger: pino({ level: "info" }, stream) }));
  app.use(express.json({ verify: captureEbayRawBody }));
  app.use("/api", createEbayDeletionRouter({ getKey: getKey ?? createPublicKeyCache(fetcher), db: () => db.client }));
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

  it("unknown kid: key lookup fails → 500 (eBay retries); failures are not cached", async () => {
    const h = harness(seed());
    const raw = notification("n2");
    expect((await h.post(raw, signatureHeader(raw, signer.privateKey, "kid-unknown"))).status).toBe(500);
    expect((await h.post(raw, signatureHeader(raw, signer.privateKey, "kid-unknown"))).status).toBe(500);
    expect(h.fetcher).toHaveBeenCalledTimes(2);
    expect(h.db.updates).toEqual([]);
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
    expect(log).toMatchObject({ dryRun: true, matched: true, counts: { sellers: 1, sellerItems: 1, bulkBatches: 1, pinSubmissions: 1, pinImageCredits: 1 } });
    const all = h.lines.join("\n");
    expect(all).not.toContain(USERNAME);
    expect(all).not.toContain("ebay-user-id-abc");
    expect(all).not.toContain("token-xyz");
  });

  it("flag on: anonymises only the matched seller's identifiers; pins and other sellers untouched", async () => {
    vi.stubEnv("EBAY_ACCOUNT_DELETION_PURGE_ENABLED", "true");
    const h = harness(seed());
    const untouched = JSON.stringify({
      other: h.tables.authorised_sellers[1], i3: h.tables.seller_items[2], b2: h.tables.bulk_image_batches[1],
      s2: h.tables.pin_submissions[1], p2: h.tables.pin_images[1], p3: h.tables.pin_images[2], pins: h.tables.pins,
    });
    const raw = notification("n7");
    expect((await h.post(raw, signatureHeader(raw))).status).toBe(204);

    const seller = h.tables.authorised_sellers[0];
    expect(seller.platform_username).toBe(anonymisedUsername(SELLER_ID));
    expect(seller.display_name).toBe(FORMER_SELLER_LABEL);
    expect(seller).toMatchObject({ status: "suspended", sync_enabled: false, sold_sync_enabled: false });
    expect(String(seller.permission_evidence)).not.toContain(USERNAME);
    expect(String(seller.notes)).toContain("eBay account deletion notice processed");
    expect(h.tables.seller_items[0].description_text).not.toContain(USERNAME);
    expect(h.tables.seller_items[0].title).toBe("Stitch LE 500");
    expect(h.tables.bulk_image_batches[0]).toMatchObject({ supplier_name: FORMER_SELLER_LABEL });
    expect(String(h.tables.bulk_image_batches[0].permission_notes)).toContain(`authorised_sellers ${SELLER_ID}`);
    expect(String(h.tables.pin_submissions[0].notes)).not.toContain(USERNAME);
    expect(h.tables.pin_submissions[0].credit_text).toBe(FORMER_SELLER_LABEL);
    expect(h.tables.pin_images[0].attribution_text).toBe(FORMER_SELLER_LABEL);

    // Rows were updated, never deleted; nothing outside the matched seller changed.
    expect(h.tables.seller_items).toHaveLength(3);
    expect(h.tables.pin_images).toHaveLength(3);
    expect(JSON.stringify({
      other: h.tables.authorised_sellers[1], i3: h.tables.seller_items[2], b2: h.tables.bulk_image_batches[1],
      s2: h.tables.pin_submissions[1], p2: h.tables.pin_images[1], p3: h.tables.pin_images[2], pins: h.tables.pins,
    })).toBe(untouched);
    expect(new Set(h.db.updates.map((u) => u.id))).toEqual(new Set([SELLER_ID, "i1", "b1", "s1", "p1"]));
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

  it("scrubText replaces the username as a whole token only", () => {
    expect(scrubText("pins", "pins")).toBe(FORMER_SELLER_LABEL);
    expect(scrubText("Disney pinsUK and pins.", "pins")).toBe(`Disney pinsUK and ${FORMER_SELLER_LABEL}.`);
  });
});
