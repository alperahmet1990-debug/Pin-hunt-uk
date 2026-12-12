/**
 * eBay Marketplace Account Deletion: find and anonymise a deleted eBay user's
 * identifiers in PinHunt's own tables.
 *
 * Where PinHunt keeps eBay user identifiers (only usernames; no eBay user ids
 * are stored anywhere), and how each row is tied to the seller:
 *   - authorised_sellers: the matched row itself (platform = 'ebay',
 *     platform_username equal to the username).
 *   - seller_items: seller_id = the seller.
 *   - bulk_image_batches: a batch named by the seller's seller_photos
 *     (bulk_batch_id) or carrying "(authorised_sellers <seller id>)" in its
 *     permission notes, as the seller-images scripts write it.
 *   - pin_submissions: source 'authorised_seller' and seller_item_id or
 *     seller_photo_id pointing at this seller's listings or photos.
 *   - pin_images: source 'authorised_seller' with source_record_id = one of
 *     the seller's seller_photos ids, or 'pinhunt_bulk_upload' with
 *     source_record_id = a bulk item from those photos or batches.
 * Candidate rows are chosen only through those links (exact ids, no text
 * search). Market tables hold no seller details.
 *
 * What changes, on those rows only (never a free-text search for the bare
 * username, which could hit ordinary words such as "pins"):
 *   - the structured token `ebay:<username>` (case-insensitive, bounded by
 *     characters that can't be part of an eBay username);
 *   - fields whose whole value is the username;
 *   - the script-written prefixes "<username> · " (batch titles) and
 *     "From authorised seller <username> (" (draft notes);
 *   - credits equal to the seller's old public credit.
 * Other mentions of the username in free text are left alone and counted as
 * `residualMentions` (counts only) for a person to review.
 *
 * Rows are kept, because pins, photos, permission records and listings depend
 * on them. The seller's syncs are switched off and an active seller is set to
 * 'suspended', since the eBay account no longer exists.
 *
 * Idempotent and retry-safe: dependent rows are fixed before the seller row,
 * so a failure part-way leaves the seller row in place and a retry finds it
 * again; once the seller row is anonymised nothing matches any more.
 *
 * Never logs or returns the username; results carry PinHunt seller ids only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const FORMER_SELLER_LABEL = "Former eBay seller";
const PAGE = 500;
/** ids per `in (...)` filter, to keep request URLs short. */
const IN_CHUNK = 100;
/** Most rows read for one seller from one table; past it the run fails so eBay retries. */
const MAX_REFS = 20_000;

const SELLER_COLUMNS =
  "id, platform, platform_username, display_name, attribution_text, allow_public_display, status, permission_evidence, permission_scope, notes, ebay_api_clearance_notes, soldgraph_clearance_notes, last_sync_error";

export interface SellerRow {
  id: string;
  platform: string;
  platform_username: string;
  display_name: string;
  attribution_text: string | null;
  allow_public_display: boolean;
  status: string;
  permission_evidence: string;
  permission_scope: string | null;
  notes: string | null;
  ebay_api_clearance_notes: string | null;
  soldgraph_clearance_notes: string | null;
  last_sync_error: string | null;
}

const SELLER_TEXT_FIELDS = [
  "display_name",
  "attribution_text",
  "permission_evidence",
  "permission_scope",
  "notes",
  "ebay_api_clearance_notes",
  "soldgraph_clearance_notes",
  "last_sync_error",
] as const;

export interface PurgeCounts {
  sellers: number;
  sellerItems: number;
  bulkBatches: number;
  pinSubmissions: number;
  pinImageCredits: number;
  /** Fields on the seller's rows that still mention the username in free text (left for review). */
  residualMentions: number;
}

export interface PurgeResult {
  counts: PurgeCounts;
  /** PinHunt authorised_sellers ids matched (internal ids, safe to log; used to replay a dry run). */
  sellerIds: string[];
}

export function emptyCounts(): PurgeCounts {
  return { sellers: 0, sellerItems: 0, bulkBatches: 0, pinSubmissions: 0, pinImageCredits: 0, residualMentions: 0 };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** LIKE pattern escaping for PostgREST ilike (%, _, * and \ are literal). */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, "\\*");
}

/** Characters that can be part of an eBay username: none of them is a boundary. */
const USERNAME_CHAR = "[\\p{L}\\p{N}._*-]";

function bounded(inner: string): RegExp {
  return new RegExp(`(?<!${USERNAME_CHAR})${inner}(?!${USERNAME_CHAR})`, "giu");
}

/** The structured token `ebay:<username>`. */
function ebayTokenRe(username: string): RegExp {
  return bounded(`ebay:${escapeRegExp(username)}`);
}

function isUsername(value: unknown, username: string): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === username.toLowerCase();
}

/** Replace `ebay:<username>` tokens with the label. */
export function scrubEbayToken(text: string, username: string): string {
  return text.replace(ebayTokenRe(username), FORMER_SELLER_LABEL);
}

/**
 * Whether the username still appears as a whole eBay-username token (for the
 * residual count only; nothing is replaced on this basis).
 */
export function mentionsUsername(text: unknown, username: string): boolean {
  return typeof text === "string" && bounded(escapeRegExp(username)).test(text);
}

/** Placeholder username: unique per seller and stable, so a retry writes the same value. */
export function anonymisedUsername(sellerId: string): string {
  return `deleted-${sellerId}`;
}

/** The seller's public credit, as the seller-images scripts compute it. */
function creditOf(s: Pick<SellerRow, "allow_public_display" | "attribution_text" | "display_name">): string | null {
  if (!s.allow_public_display) return null;
  const c = (s.attribution_text ?? "").trim() || (s.display_name ?? "").trim();
  return c ? c.slice(0, 120) : null;
}

function check(error: unknown, step: string): void {
  if (error) throw new EbayDeletionError(step);
}

export class EbayDeletionError extends Error {
  constructor(readonly step: string) {
    super(`eBay account deletion failed at ${step}`);
    this.name = "EbayDeletionError";
  }
}

/** eBay sellers whose username equals `username` (case-insensitive, exact). */
export async function findSellers(db: SupabaseClient, username: string): Promise<SellerRow[]> {
  const { data, error } = await db
    .from("authorised_sellers")
    .select(SELLER_COLUMNS)
    .eq("platform", "ebay")
    .ilike("platform_username", escapeLike(username));
  check(error, "find_sellers");
  return ((data ?? []) as SellerRow[]).filter((s) => s.platform === "ebay" && isUsername(s.platform_username, username));
}

type Row = Record<string, unknown> & { id: string };

/** Read every row of a filtered query, a page at a time (ordered by id). Fails past MAX_REFS. */
async function readAll(
  query: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
  step: string,
): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    if (from >= MAX_REFS) throw new EbayDeletionError(`${step}_too_many_rows`);
    const { data, error } = await query(from, from + PAGE - 1);
    check(error, step);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Rows of `table` whose `column` is one of `ids` (chunked, all pages). */
async function readIn(db: SupabaseClient, table: string, columns: string, column: string, ids: string[], extra?: (q: any) => any): Promise<Row[]> {
  const out: Row[] = [];
  for (const chunk of chunks([...new Set(ids)], IN_CHUNK)) {
    out.push(
      ...(await readAll((from, to) => {
        let q = db.from(table).select(columns).in(column, chunk);
        if (extra) q = extra(q);
        return q.order("id").range(from, to);
      }, table)),
    );
  }
  return out;
}

/** Everything structurally tied to one seller. */
interface SellerScope {
  items: Row[];
  photos: Row[];
  batches: Row[];
  submissions: Row[];
  images: Row[];
}

async function loadScope(db: SupabaseClient, sellerId: string): Promise<SellerScope> {
  const items = await readAll(
    (from, to) => db.from("seller_items").select("id, seller_id, title, description_text").eq("seller_id", sellerId).order("id").range(from, to),
    "seller_items",
  );
  const photos = await readAll(
    (from, to) => db.from("seller_photos").select("id, seller_id, bulk_item_id, bulk_batch_id").eq("seller_id", sellerId).order("id").range(from, to),
    "seller_photos",
  );
  // Batches: linked from the seller's photos, or written with "(authorised_sellers <id>)".
  // The id is a UUID from our own row, so the pattern has no wildcards in it.
  const marker = `(authorised_sellers ${sellerId})`;
  const noted = await readAll(
    (from, to) =>
      db.from("bulk_image_batches").select("id, title, supplier_name, permission_notes").ilike("permission_notes", `%${escapeLike(marker)}%`).order("id").range(from, to),
    "bulk_image_batches",
  );
  const linkedIds = photos.map((p) => p.bulk_batch_id).filter((v): v is string => typeof v === "string");
  const linked = await readIn(db, "bulk_image_batches", "id, title, supplier_name, permission_notes", "id", linkedIds);
  const batchById = new Map<string, Row>();
  for (const b of noted) if (typeof b.permission_notes === "string" && b.permission_notes.toLowerCase().includes(marker.toLowerCase())) batchById.set(b.id, b);
  for (const b of linked) batchById.set(b.id, b);
  const batches = [...batchById.values()];

  const itemIds = items.map((i) => i.id);
  const photoIds = photos.map((p) => p.id);
  const submissionById = new Map<string, Row>();
  const onlySeller = (q: any) => q.eq("source", "authorised_seller");
  for (const r of await readIn(db, "pin_submissions", "id, source, seller_item_id, seller_photo_id, notes, credit_text", "seller_item_id", itemIds, onlySeller)) submissionById.set(r.id, r);
  for (const r of await readIn(db, "pin_submissions", "id, source, seller_item_id, seller_photo_id, notes, credit_text", "seller_photo_id", photoIds, onlySeller)) submissionById.set(r.id, r);
  const submissions = [...submissionById.values()].filter(
    (r) => r.source === "authorised_seller" && (itemIds.includes(r.seller_item_id as string) || photoIds.includes(r.seller_photo_id as string)),
  );

  const bulkItemIds = new Set<string>();
  for (const p of photos) if (typeof p.bulk_item_id === "string") bulkItemIds.add(p.bulk_item_id);
  for (const i of await readIn(db, "bulk_image_items", "id, batch_id", "batch_id", batches.map((b) => b.id))) bulkItemIds.add(i.id);
  const images = [
    ...(await readIn(db, "pin_images", "id, source, source_record_id, attribution_text", "source_record_id", photoIds, (q) => q.eq("source", "authorised_seller"))),
    ...(await readIn(db, "pin_images", "id, source, source_record_id, attribution_text", "source_record_id", [...bulkItemIds], (q) => q.eq("source", "pinhunt_bulk_upload"))),
  ].filter(
    (r) =>
      (r.source === "authorised_seller" && photoIds.includes(r.source_record_id as string)) ||
      (r.source === "pinhunt_bulk_upload" && bulkItemIds.has(r.source_record_id as string)),
  );
  return { items, photos, batches, submissions, images };
}

interface Patcher {
  key: Exclude<keyof PurgeCounts, "sellers" | "residualMentions">;
  table: string;
  rows: (scope: SellerScope) => Row[];
  /** The update for one row, or null when nothing would change. The only matcher: selection is rows with a patch. */
  patch: (row: Row) => Record<string, unknown> | null;
  /** Text fields checked for leftover free-text mentions after the patch. */
  fields: string[];
}

function patchersFor(seller: SellerRow, username: string): Patcher[] {
  const oldCredit = creditOf(seller);
  const scrubbed = sellerTextPatch(seller, username);
  const newCredit = creditOf({
    allow_public_display: seller.allow_public_display,
    attribution_text: (scrubbed.attribution_text as string | null | undefined) ?? seller.attribution_text,
    display_name: (scrubbed.display_name as string | undefined) ?? seller.display_name,
  });
  const creditChanges = oldCredit != null && newCredit != null && oldCredit !== newCredit;
  const u = escapeRegExp(username);
  const titlePrefix = new RegExp(`^${u} · `, "iu");
  const draftPrefix = new RegExp(`^From authorised seller ${u} \\(`, "iu");

  /** Structured replacements for one text field. */
  const field = (value: unknown, extra?: (s: string) => string): string | null => {
    if (typeof value !== "string") return null;
    if (isUsername(value, username)) return FORMER_SELLER_LABEL;
    let next = scrubEbayToken(value, username);
    if (extra) next = extra(next);
    return next === value ? null : next;
  };
  const collect = (row: Row, specs: Array<[string, ((s: string) => string)?, number?]>) => {
    const out: Record<string, unknown> = {};
    for (const [f, extra, max] of specs) {
      const v = field(row[f], extra);
      if (v != null) out[f] = max ? v.slice(0, max) : v;
    }
    return out;
  };

  return [
    {
      key: "sellerItems",
      table: "seller_items",
      rows: (s) => s.items,
      fields: ["title", "description_text"],
      patch: (row) => {
        const out = collect(row, [["title", undefined, 120], ["description_text", undefined, 20000]]);
        return Object.keys(out).length ? out : null;
      },
    },
    {
      key: "bulkBatches",
      table: "bulk_image_batches",
      rows: (s) => s.batches,
      fields: ["title", "supplier_name", "permission_notes"],
      patch: (row) => {
        const out = collect(row, [
          ["title", (t) => t.replace(titlePrefix, `${FORMER_SELLER_LABEL} · `), 120],
          ["supplier_name", undefined, 200],
          ["permission_notes", undefined, 2000],
        ]);
        return Object.keys(out).length ? out : null;
      },
    },
    {
      key: "pinSubmissions",
      table: "pin_submissions",
      rows: (s) => s.submissions,
      fields: ["notes"],
      patch: (row) => {
        const out = collect(row, [["notes", (t) => t.replace(draftPrefix, `From authorised seller ${FORMER_SELLER_LABEL} (`), 2000]]);
        if (creditChanges && row.credit_text === oldCredit) out.credit_text = newCredit;
        return Object.keys(out).length ? out : null;
      },
    },
    {
      key: "pinImageCredits",
      table: "pin_images",
      rows: (s) => s.images,
      fields: [],
      patch: (row) => (creditChanges && row.attribution_text === oldCredit ? { attribution_text: newCredit } : null),
    },
  ];
}

/** Structured replacements on the seller row's own text fields. */
function sellerTextPatch(seller: SellerRow, username: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of SELLER_TEXT_FIELDS) {
    const v = seller[f];
    if (typeof v !== "string") continue;
    const next = isUsername(v, username) ? FORMER_SELLER_LABEL : scrubEbayToken(v, username);
    if (next !== v) out[f] = next;
  }
  return out;
}

/** The seller row update (applied last). */
export function sellerPatch(seller: SellerRow, username: string, now: Date): Record<string, unknown> {
  const out: Record<string, unknown> = { platform_username: anonymisedUsername(seller.id), ...sellerTextPatch(seller, username) };
  out.sync_enabled = false;
  out.sold_sync_enabled = false;
  if (seller.status === "active") out.status = "suspended";
  const stamp = `eBay account deletion notice processed ${now.toISOString().slice(0, 10)}; username removed.`;
  const notes = typeof out.notes === "string" ? out.notes : seller.notes;
  out.notes = notes ? `${notes}\n${stamp}` : stamp;
  return out;
}

/** The planned changes for one seller (what a dry run counts and a real run writes). */
export async function planSellerDeletion(db: SupabaseClient, seller: SellerRow, username: string) {
  const scope = await loadScope(db, seller.id);
  const changes: Array<{ table: string; key: Patcher["key"]; id: string; patch: Record<string, unknown> }> = [];
  let residual = 0;
  for (const p of patchersFor(seller, username)) {
    for (const row of p.rows(scope)) {
      const patch = p.patch(row);
      if (patch) changes.push({ table: p.table, key: p.key, id: row.id, patch });
      const after = { ...row, ...(patch ?? {}) };
      for (const f of p.fields) if (mentionsUsername(after[f], username)) residual++;
    }
  }
  const sellerAfter = { ...seller, ...sellerTextPatch(seller, username) };
  for (const f of SELLER_TEXT_FIELDS) if (mentionsUsername(sellerAfter[f], username)) residual++;
  return { changes, residual };
}

async function processSeller(db: SupabaseClient, seller: SellerRow, username: string, counts: PurgeCounts, opts: { dryRun: boolean; now?: Date }) {
  counts.sellers++;
  const plan = await planSellerDeletion(db, seller, username);
  counts.residualMentions += plan.residual;
  for (const c of plan.changes) {
    if (!opts.dryRun) {
      const { error } = await db.from(c.table).update(c.patch).eq("id", c.id);
      check(error, c.table);
    }
    counts[c.key]++;
  }
  if (!opts.dryRun) {
    const { error } = await db
      .from("authorised_sellers")
      .update(sellerPatch(seller, username, opts.now ?? new Date()))
      .eq("id", seller.id)
      .eq("platform_username", seller.platform_username);
    check(error, "authorised_sellers");
  }
}

/**
 * Count (dryRun) or anonymise every stored identifier for `username`.
 * Returns counts and PinHunt seller ids only.
 */
export async function processEbayUserDeletion(
  db: SupabaseClient,
  username: string,
  opts: { dryRun: boolean; now?: Date },
): Promise<PurgeResult> {
  const counts = emptyCounts();
  const name = username.trim();
  if (!name) return { counts, sellerIds: [] };
  const sellers = await findSellers(db, name);
  for (const seller of sellers) await processSeller(db, seller, name, counts, opts);
  return { counts, sellerIds: sellers.map((s) => s.id) };
}

/**
 * Replay a dry-run match once the purge is enabled: process the seller by its
 * PinHunt id (logged by the dry run). The username is read from the row,
 * which a dry run leaves unchanged; an already-anonymised seller is skipped.
 */
export async function processEbaySellerDeletionById(
  db: SupabaseClient,
  sellerId: string,
  opts: { dryRun: boolean; now?: Date },
): Promise<PurgeResult> {
  const counts = emptyCounts();
  const { data, error } = await db.from("authorised_sellers").select(SELLER_COLUMNS).eq("id", sellerId).limit(1);
  check(error, "find_seller_by_id");
  const seller = ((data ?? []) as SellerRow[])[0];
  if (!seller || seller.platform !== "ebay" || seller.platform_username === anonymisedUsername(seller.id)) return { counts, sellerIds: [] };
  await processSeller(db, seller, seller.platform_username, counts, opts);
  return { counts, sellerIds: [seller.id] };
}
