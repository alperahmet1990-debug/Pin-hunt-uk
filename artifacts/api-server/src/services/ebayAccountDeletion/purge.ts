/**
 * eBay Marketplace Account Deletion: find and anonymise a deleted eBay user's
 * identifiers in PinHunt's own tables.
 *
 * Where PinHunt keeps eBay user identifiers (only usernames; no eBay user ids
 * are stored anywhere):
 *   - authorised_sellers.platform_username (platform = 'ebay'), and the same
 *     username inside that row's free text (display_name, attribution_text,
 *     permission_evidence, permission_scope, notes, clearance notes, last sync error)
 *   - bulk_image_batches.permission_notes / supplier_name / title, written by
 *     the seller-images scripts as "Authorised seller ebay:<username> (authorised_sellers <id>)"
 *   - pin_submissions.notes ("… (ebay:<username>) …") and credit_text on
 *     seller-sourced drafts
 *   - pin_images.attribution_text, when the seller's public credit is the
 *     username, on that seller's photos only: source 'authorised_seller' with
 *     source_record_id = seller_photos.id, or 'pinhunt_bulk_upload' with
 *     source_record_id = a bulk item from seller_photos.bulk_item_id or from
 *     one of the seller's batches. Another source with the same credit text
 *     is never touched.
 *   - seller_items.title / description_text for that seller's listings
 *     (rows chosen by seller_id; the text match is done here, not in SQL)
 * Market tables (market_listings etc.) hold no seller details; the Browse
 * adapter's per-seller key is in memory only.
 *
 * What changes: only the username (and a credit that is just the username) is
 * replaced. Rows are kept, because pins, photos, permission records and
 * listings depend on them. The seller's syncs are switched off and an active
 * seller is set to 'suspended', since the eBay account no longer exists.
 *
 * Idempotent and retry-safe: dependent rows are fixed before the seller row,
 * so a failure part-way leaves the username in place and a retry finds it
 * again; once the seller row is anonymised nothing matches any more.
 *
 * Never logs or returns the username.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const FORMER_SELLER_LABEL = "Former eBay seller";
const MAX_ROUNDS = 20;
const PAGE = 500;
/** ids per `in (...)` filter, to keep request URLs short. */
const IN_CHUNK = 100;
/** Most rows read when listing a seller's photos, items or batches. */
const MAX_REFS = 20_000;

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
}

export function emptyCounts(): PurgeCounts {
  return { sellers: 0, sellerItems: 0, bulkBatches: 0, pinSubmissions: 0, pinImageCredits: 0 };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** LIKE pattern escaping for PostgREST ilike (%, _ and \ are literal). */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Every case-insensitive occurrence of the username bounded by the start or
 * end of the text or by a non-alphanumeric character (so `-`, `_` and `.`
 * are boundaries; `nameX` is not a match).
 */
function tokenRe(username: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(username)}(?![\\p{L}\\p{N}])`, "giu");
}

/** Replace the username in free text; a value that is only the username becomes the label. */
export function scrubText(text: string, username: string): string {
  if (text.trim().toLowerCase() === username.toLowerCase()) return FORMER_SELLER_LABEL;
  return text.replace(tokenRe(username), FORMER_SELLER_LABEL);
}

export function containsUsername(text: string | null | undefined, username: string): boolean {
  if (!text) return false;
  return tokenRe(username).test(text);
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

/** eBay sellers whose username equals `username` (case-insensitive). */
export async function findSellers(db: SupabaseClient, username: string): Promise<SellerRow[]> {
  const { data, error } = await db
    .from("authorised_sellers")
    .select(
      "id, platform, platform_username, display_name, attribution_text, allow_public_display, status, permission_evidence, permission_scope, notes, ebay_api_clearance_notes, soldgraph_clearance_notes, last_sync_error",
    )
    .eq("platform", "ebay")
    .ilike("platform_username", escapeLike(username));
  check(error, "find_sellers");
  return ((data ?? []) as SellerRow[]).filter((s) => s.platform_username.toLowerCase() === username.toLowerCase());
}

type Row = Record<string, unknown> & { id: string };

/** Read every row of a filtered query, a page at a time (ordered by id). */
async function readAll(
  query: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
  step: string,
): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; from < MAX_REFS; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    check(error, step);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/**
 * The pin_images source references that belong to this seller, the same
 * links the seller-images pipeline writes (migrations 090 / 092 / 096).
 */
async function sellerImageRefs(db: SupabaseClient, sellerId: string): Promise<{ sellerPhotoIds: string[]; bulkItemIds: string[] }> {
  const photos = await readAll(
    (from, to) => db.from("seller_photos").select("id, bulk_item_id").eq("seller_id", sellerId).order("id").range(from, to),
    "seller_photos",
  );
  const batches = await readAll(
    (from, to) => db.from("bulk_image_batches").select("id").ilike("permission_notes", `%authorised_sellers ${sellerId}%`).order("id").range(from, to),
    "bulk_image_batches_ids",
  );
  const bulkItemIds = new Set<string>();
  for (const p of photos) if (typeof p.bulk_item_id === "string") bulkItemIds.add(p.bulk_item_id);
  for (const ids of chunks(batches.map((b) => b.id), IN_CHUNK)) {
    const items = await readAll(
      (from, to) => db.from("bulk_image_items").select("id").in("batch_id", ids).order("id").range(from, to),
      "bulk_image_items",
    );
    for (const i of items) bulkItemIds.add(i.id);
  }
  return { sellerPhotoIds: photos.map((p) => p.id), bulkItemIds: [...bulkItemIds] };
}

interface TableJob {
  key: Exclude<keyof PurgeCounts, "sellers">;
  /** Rows that still need a change (at most one page). */
  find: () => Promise<Row[]>;
  /** The update for one row, or null when nothing would change. */
  patch: (row: Row) => Record<string, unknown> | null;
  table: string;
}

function jobsFor(db: SupabaseClient, seller: SellerRow, username: string): TableJob[] {
  const like = `%${escapeLike(username)}%`;
  const oldCredit = creditOf(seller);
  const newCredit = creditOf({
    allow_public_display: seller.allow_public_display,
    attribution_text: seller.attribution_text == null ? null : scrubText(seller.attribution_text, username),
    display_name: scrubText(seller.display_name, username),
  });
  const creditChanges = oldCredit != null && newCredit != null && oldCredit !== newCredit;

  const scrubFields = (row: Row, fields: string[]) => {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const v = row[f];
      if (typeof v === "string" && containsUsername(v, username)) out[f] = scrubText(v, username).slice(0, f === "title" ? 120 : 20000);
    }
    return Object.keys(out).length ? out : null;
  };

  const jobs: TableJob[] = [
    {
      key: "sellerItems",
      table: "seller_items",
      // Exact match on seller_id only; the username is found in JS, so no
      // LIKE wildcard or filter-syntax character in it can widen the match.
      find: async () => {
        const rows = await readAll(
          (from, to) => db.from("seller_items").select("id, seller_id, title, description_text").eq("seller_id", seller.id).order("id").range(from, to),
          "seller_items",
        );
        return rows.filter((r) => r.seller_id === seller.id && (containsUsername(r.title as string, username) || containsUsername(r.description_text as string, username)));
      },
      patch: (row) => scrubFields(row, ["title", "description_text"]),
    },
    {
      key: "bulkBatches",
      table: "bulk_image_batches",
      find: async () => {
        const { data, error } = await db
          .from("bulk_image_batches")
          .select("id, title, supplier_name, permission_notes")
          .ilike("permission_notes", `%authorised_sellers ${seller.id}%`)
          .ilike("permission_notes", like)
          .limit(PAGE);
        check(error, "bulk_image_batches");
        return (data ?? []) as Row[];
      },
      patch: (row) => scrubFields(row, ["title", "supplier_name", "permission_notes"]),
    },
    {
      key: "pinSubmissions",
      table: "pin_submissions",
      find: async () => {
        const { data, error } = await db
          .from("pin_submissions")
          .select("id, notes, credit_text")
          .eq("source", "authorised_seller")
          .ilike("notes", `%ebay:${escapeLike(username)}%`)
          .limit(PAGE);
        check(error, "pin_submissions");
        return (data ?? []) as Row[];
      },
      patch: (row) => {
        const out = scrubFields(row, ["notes"]) ?? {};
        if (creditChanges && row.credit_text === oldCredit) out.credit_text = newCredit;
        return Object.keys(out).length ? out : null;
      },
    },
  ];

  if (creditChanges) {
    let refs: ReturnType<typeof sellerImageRefs> | null = null;
    jobs.push({
      key: "pinImageCredits",
      table: "pin_images",
      find: async () => {
        refs ??= sellerImageRefs(db, seller.id);
        const { sellerPhotoIds, bulkItemIds } = await refs;
        const groups: Array<[string, string[]]> = [
          ["authorised_seller", sellerPhotoIds],
          ["pinhunt_bulk_upload", bulkItemIds],
        ];
        const out: Row[] = [];
        for (const [source, ids] of groups) {
          for (const chunk of chunks(ids, IN_CHUNK)) {
            const { data, error } = await db
              .from("pin_images")
              .select("id, attribution_text")
              .eq("attribution_text", oldCredit)
              .eq("source", source)
              .in("source_record_id", chunk)
              .limit(PAGE - out.length);
            check(error, "pin_images");
            out.push(...((data ?? []) as Row[]));
            if (out.length >= PAGE) return out;
          }
        }
        return out;
      },
      patch: () => ({ attribution_text: newCredit }),
    });
  }
  return jobs;
}

/** The seller row update (applied last). */
export function sellerPatch(seller: SellerRow, username: string, now: Date): Record<string, unknown> {
  const out: Record<string, unknown> = { platform_username: anonymisedUsername(seller.id) };
  for (const f of SELLER_TEXT_FIELDS) {
    const v = seller[f];
    if (typeof v === "string" && containsUsername(v, username)) out[f] = scrubText(v, username);
  }
  out.sync_enabled = false;
  out.sold_sync_enabled = false;
  if (seller.status === "active") out.status = "suspended";
  const stamp = `eBay account deletion notice processed ${now.toISOString().slice(0, 10)}; username removed.`;
  const notes = typeof out.notes === "string" ? out.notes : seller.notes;
  out.notes = notes ? `${notes}\n${stamp}` : stamp;
  return out;
}

/**
 * Count (dryRun) or anonymise every stored identifier for `username`.
 * Returns counts only.
 */
export async function processEbayUserDeletion(
  db: SupabaseClient,
  username: string,
  opts: { dryRun: boolean; now?: Date },
): Promise<PurgeCounts> {
  const counts = emptyCounts();
  const name = username.trim();
  if (!name) return counts;
  const sellers = await findSellers(db, name);
  for (const seller of sellers) {
    counts.sellers++;
    for (const job of jobsFor(db, seller, name)) {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const rows = await job.find();
        const changes = rows.map((r) => [r, job.patch(r)] as const).filter(([, p]) => p);
        if (opts.dryRun) {
          counts[job.key] += changes.length;
          break;
        }
        for (const [row, patch] of changes) {
          const { error } = await db.from(job.table).update(patch!).eq("id", row.id);
          check(error, job.table);
          counts[job.key]++;
        }
        // Updated rows no longer match, so the next page is fresh; stop when
        // a page had nothing left to change.
        if (rows.length < PAGE || changes.length === 0) break;
      }
    }
    if (!opts.dryRun) {
      const { error } = await db
        .from("authorised_sellers")
        .update(sellerPatch(seller, name, opts.now ?? new Date()))
        .eq("id", seller.id)
        .eq("platform_username", seller.platform_username);
      check(error, "authorised_sellers");
    }
  }
  return counts;
}
