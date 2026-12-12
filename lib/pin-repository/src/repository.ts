import type {
  PinSetSummary,
  CatalogueBrowsePin,
  CatalogueBrowsePageQuery,
  CatalogueBrowseFacets,
  CatalogueBrowseFacetsQuery,
  CataloguePin,
  CreatePinInput,
  MissingImageCounts,
  PinFilters,
  PinMatch,
  SubmitMissingPinInput,
  UpdatePinInput,
} from './types';

/**
 * PinRepository — the single point of access for catalogue data.
 *
 * All screens and services MUST use this interface; no component may query
 * Supabase (or any other data source) directly.
 *
 * Implementations:
 *  - SupabasePinRepository   current implementation
 *  - (future) CachedPinRepository   wraps any impl with in-memory cache
 *  - (future) RemoteCataloguePinRepository   licensed external API
 */
export interface PinRepository {
  // ── Catalogue queries ────────────────────────────────────────────────────

  /**
   * Full-text search across title, brand, collection and characters.
   * Pass an empty string to list all accessible pins (subject to RLS + filters).
   */
  searchPins(query: string, filters?: PinFilters): Promise<CataloguePin[]>;

  /**
   * Same matching as searchPins, but returns one page (`filters.limit` from
   * `filters.offset`) plus the total number of matching pins.
   */
  searchPinsPage(
    query: string,
    filters?: PinFilters,
  ): Promise<{ pins: CataloguePin[]; total: number }>;

  /**
   * pinhunt_ids of verified, active pins whose title has a word spelled close
   * to `term` but not `term` itself ("Malificent" for "Maleficent"), closest
   * first (migration 105, service role only). [] where the database has no such
   * search or this client may not call it. Optional: not every repository has it.
   */
  similarTitleIds?(term: string, limit?: number): Promise<string[]>;

  /** The pins for similarTitleIds, loaded through this repository's usual query, in the same order. */
  searchSimilarTitles?(term: string, limit?: number): Promise<CataloguePin[]>;

  /**
   * Fetch a single pin by its stable pinhunt_id (e.g. "PHUK-00000001").
   * Returns null if not found or not accessible via RLS.
   */
  getPinById(pinhuntId: string): Promise<CataloguePin | null>;

  /** Alias for getPinById — always queries by pinhunt_id. */
  getPinByPinhuntId(pinhuntId: string): Promise<CataloguePin | null>;

  /** All accessible pins belonging to a named series / collection. */
  getPinsBySeries(series: string): Promise<CataloguePin[]>;

  /**
   * Validated set summaries from the trusted catalogue (pin_sets table).
   * Used to show expected totals for ongoing sets, e.g. "7 of 12 released".
   * Returns [] when the table is empty or unavailable.
   *
   * Pass `names` (set names, i.e. pin `collection` values) to fetch just
   * those sets. With no names it pages through every set, which is ~13k
   * rows with the Pin & Pop catalogue, so callers should pass names.
   */
  getSetSummaries(names?: string[]): Promise<PinSetSummary[]>;

  /** Every set name in the catalogue (names only, for suggestion lists). */
  getAllSetNames(): Promise<string[]>;

  /**
   * Every publicly browsable pin (verified, searchable, not archived) as
   * lightweight rows, ordered by set then title. Pages internally past the
   * PostgREST row cap — for the Browse Entire Catalogue screen.
   */
  getCatalogueBrowseIndex(): Promise<CatalogueBrowsePin[]>;

  /**
   * One page of browsable pins (same visibility as getCatalogueBrowseIndex),
   * filtered and ordered on the server. Use this rather than the whole index
   * once the catalogue is large (Pin & Pop: ~116k pins).
   */
  getCatalogueBrowsePage(q: CatalogueBrowsePageQuery): Promise<{ rows: CatalogueBrowsePin[]; total: number | null }>;

  /**
   * The Set, Year and Edition choices that still have pins for these
   * filters, with counts (same visibility as getCatalogueBrowsePage).
   * Resolves null when the server does not offer it yet (migration 109 not
   * applied); callers then keep their fixed lists.
   */
  getCatalogueBrowseFacets(q: CatalogueBrowseFacetsQuery): Promise<CatalogueBrowseFacets | null>;

  /**
   * Pins whose current photo is an approved contributed photo, most recently
   * approved first (Home "New in the catalogue", migration 131). Same
   * visibility as getCatalogueBrowsePage. Resolves null when the server does
   * not offer it yet (131 not applied); callers then show the newest pins.
   * Optional so other implementations need not offer it.
   */
  getRecentlyPhotographedPins?(q: { offset: number; limit: number }): Promise<CatalogueBrowsePin[] | null>;

  /** Fetch multiple pins by their PinHunt IDs (order not guaranteed). */
  getPinsByIds(pinhuntIds: string[]): Promise<CataloguePin[]>;

  /**
   * All accessible pins featuring a character (case-insensitive substring match).
   * e.g. "Mickey" matches "Mickey Mouse".
   */
  getPinsByCharacter(character: string): Promise<CataloguePin[]>;

  /**
   * All accessible pins in a given category (case-insensitive substring match).
   * e.g. "Hidden" matches "Hidden Disney", "Hidden Mickey".
   */
  getPinsByCategory(category: string): Promise<CataloguePin[]>;

  /**
   * Distinct values of a text column (brand or collection) for autocomplete.
   * Optional case-insensitive substring `search` narrows the results.
   * Returned values are sorted alphabetically and capped at `limit` (default 25).
   */
  getDistinctFieldValues(
    field: 'brand' | 'collection',
    search?: string,
    limit?: number,
  ): Promise<string[]>;

  /**
   * Exact counts of pins still missing images, for backfill progress tracking.
   * Uses head-count queries so it stays cheap even with tens of thousands of pins.
   */
  countMissingImages(): Promise<MissingImageCounts>;

  /**
   * Resolve a pin's catalogue_source (CataloguePin.catalogueSource, e.g.
   * "collectible_pintrader") to its public display name from the
   * catalogue_sources registry, for subtle attribution on Pin Detail.
   * Returns null when the source is unregistered/unknown — never invent one.
   */
  getCatalogueSourceDisplayName(sourceId: string): Promise<string | null>;

  /**
   * The attribution line to show for a catalogue source: its registered
   * attribution_text (licence wording, e.g. Pin & Pop's "Pin data provided by
   * Pin & Pop (pinandpop.com)"), else "Pin data · <display name>". Null for an
   * unknown source.
   */
  getCatalogueSourceAttribution(sourceId: string): Promise<string | null>;

  /**
   * The public credit for a catalogue photo (pin_images.attribution_text,
   * migration 092), e.g. an authorised seller's name, shown as
   * "Photo: <credit>". Null when the photo has no credit, isn't public, or 092
   * isn't applied. Optional so test fakes needn't implement it.
   */
  getPhotoCredit?(imageUrl: string): Promise<string | null>;

  // ── Catalogue writes ─────────────────────────────────────────────────────
  // Intended for admin tooling and import pipelines, not end-user screens.
  // Requires service-role key or admin privileges.

  /**
   * Insert or update a pin in the catalogue.
   * Idempotent: upserts by pinhunt_id.
   * Also manages junction rows for characters and categories.
   */
  createPin(input: CreatePinInput): Promise<CataloguePin>;

  /**
   * Update catalogue fields on an existing pin (by pinhunt_id).
   * NEVER touches user collection records, photos, notes or trade history.
   */
  updatePin(pinhuntId: string, input: UpdatePinInput): Promise<CataloguePin>;

  /**
   * Set a pin's front photo only while its current one is still `expected`
   * (null: no photo). A compare-and-set, so two reviewers approving photos of
   * the same pin can't silently overwrite each other (#916). `imageUrl` null
   * clears it. True when it was set. Optional: not every repository has it.
   */
  setPinImageIfCurrent?(pinhuntId: string, imageUrl: string | null, expected: string | null): Promise<boolean>;

  /**
   * Permanently delete a pin from the catalogue (by pinhunt_id).
   * Also removes the pin's front/back images from the `pin-catalogue`
   * storage bucket (best-effort: storage failures are logged, not thrown).
   * Throws PinRepositoryError('NOT_FOUND') if the pin does not exist.
   */
  deletePin(pinhuntId: string): Promise<void>;

  // ── Community contribution ───────────────────────────────────────────────

  /**
   * Record a user-submitted "missing pin" report.
   * Inserts with status='pending_review' and isUserSubmitted=true.
   * A moderator must approve before it becomes publicly visible.
   */
  submitMissingPin(input: SubmitMissingPinInput): Promise<CataloguePin>;

  // ── Scan matching ────────────────────────────────────────────────────────

  /**
   * Vision-based scan matching against the live catalogue.
   * Requires an AiMatchAdapter at construction time.
   * Throws PinRepositoryError('AI_ADAPTER_REQUIRED') otherwise —
   * mobile callers should route through POST /api/scan/identify instead.
   */
  findPossibleMatches(imageBase64: string, mimeType?: string): Promise<PinMatch[]>;
}

// ─── Error type ───────────────────────────────────────────────────────────────
export type PinRepositoryErrorCode =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'AI_ADAPTER_REQUIRED'
  | 'UPSTREAM_ERROR'
  | 'INVALID_INPUT';

export class PinRepositoryError extends Error {
  constructor(
    public readonly code: PinRepositoryErrorCode,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'PinRepositoryError';
  }
}
