import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { makerOrFilter } from './catalogue-makers';
import { PinRepositoryError, type PinRepository } from './repository';
import type {
  AiMatchAdapter,
  CatalogueBrowsePin,
  CatalogueBrowsePageQuery,
  CatalogueBrowseFacets,
  CatalogueBrowseFacetsQuery,
  CataloguePin,
  CataloguePinStatus,
  CreatePinInput,
  ExternalIdentifiers,
  MissingImageCounts,
  PinFilters,
  PinMatch,
  PinSetSummary,
  PinVerificationStatus,
  SubmitMissingPinInput,
  UpdatePinInput,
} from './types';
import type { Database } from './database.types';
import { parseCatalogueBrowseFacets } from './browse-facets';

// ─── DB row shape (with joined relations) ─────────────────────────────────────

interface PinRow {
  id: string;                    // UUID primary key (internal)
  pinhunt_id: string;            // stable public catalogue ID
  title: string;
  brand: string;
  collection: string;
  release_date: string | null;
  release_year: number | null;
  retail_price: number | null;
  currency: string;
  limited_edition_size: number | null;
  estimated_value_gbp: number | null;
  description: string | null;
  is_new_release: boolean;
  origin: string | null;
  edition_type: string | null;
  image_url: string | null;
  back_image_url: string | null;
  external_identifiers: ExternalIdentifiers;
  verification_status: string;
  status: string;
  is_user_submitted: boolean;
  submitted_by: string | null;
  catalogue_source: string | null;
  catalogue_updated_at: string | null;
  manufacturer: string | null;
  retailer: string | null;
  source_url: string | null;
  confidence_level: string | null;
  is_seed_record: boolean;
  needs_review: boolean;
  needs_front_image: boolean;
  needs_back_image: boolean;
  import_batch_id: string | null;
  main_character: string | null;
  all_characters: string | null;
  character_confidence: string | null;
  character_review_status: string | null;
  catalogue_status: string | null;
  is_searchable: boolean | null;
  normalised_series: string | null;
  search_aliases: string | null;
  validation_tier: string | null;
  main_subject: string | null;
  created_at: string;
  updated_at: string;
  // Joined via PostgREST resource embedding
  pin_characters: Array<{ characters: { name: string } }> | null;
  pin_categories: Array<{ categories: { name: string } }> | null;
}

// ─── Row → domain mapping ──────────────────────────────────────────────────────

function rowToPin(row: PinRow): CataloguePin {
  return {
    // CataloguePin.id = pinhunt_id (stable, app-facing identifier)
    id: row.pinhunt_id,
    title: row.title,
    brand: row.brand,
    collection: row.collection,
    characters: row.pin_characters?.map(pc => pc.characters.name) ?? [],
    categories: row.pin_categories?.map(pc => pc.categories.name) ?? [],
    releaseDate: row.release_date ?? undefined,
    releaseYear: row.release_year ?? undefined,
    retailPriceGBP: row.retail_price ?? undefined,
    currency: row.currency,
    limitedEditionSize: row.limited_edition_size ?? undefined,
    estimatedValueGBP: row.estimated_value_gbp ?? undefined,
    description: row.description ?? undefined,
    isNewRelease: row.is_new_release,
    origin: row.origin ?? undefined,
    edition: row.edition_type ?? undefined,      // maps edition_type → edition
    imageUrl: row.image_url ?? undefined,
    backImageUrl: row.back_image_url ?? undefined,
    externalIdentifiers: row.external_identifiers ?? {},
    verificationStatus: row.verification_status as PinVerificationStatus,
    status: row.status as CataloguePinStatus,
    isUserSubmitted: row.is_user_submitted,
    submittedBy: row.submitted_by ?? undefined,
    catalogueSource: row.catalogue_source ?? undefined,
    manufacturer: row.manufacturer ?? undefined,
    retailer: row.retailer ?? undefined,
    sourceUrl: row.source_url ?? undefined,
    confidenceLevel: row.confidence_level ?? undefined,
    isSeedRecord: row.is_seed_record ?? false,
    needsReview: row.needs_review ?? false,
    needsFrontImage: row.needs_front_image ?? false,
    needsBackImage: row.needs_back_image ?? false,
    importBatchId: row.import_batch_id ?? undefined,
    mainCharacter: row.main_character ?? undefined,
    allCharacters: row.all_characters ?? undefined,
    characterConfidence: row.character_confidence ?? undefined,
    characterReviewStatus: row.character_review_status ?? undefined,
    catalogueStatus: row.catalogue_status ?? undefined,
    isSearchable: row.is_searchable ?? undefined,
    normalisedSeries: row.normalised_series ?? undefined,
    searchAliases: row.search_aliases ?? undefined,
    validationTier: row.validation_tier ?? undefined,
    mainSubject: row.main_subject ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    catalogueUpdatedAt: row.catalogue_updated_at ?? undefined,
  };
}

// ─── SELECT fragment (reused across all pin queries) ─────────────────────────

/** Search words: PostgREST .or() syntax breaks on , ( ) . inside patterns, so they split words. */
export function searchTokens(query: string): string[] {
  return query.trim().replace(/[,().]/g, ' ').split(/\s+/).filter(Boolean);
}

/** Words sent to the Browse Catalogue search and filter counts: what 110's search reads, so both agree. */
const BROWSE_SEARCH_MAX_WORDS = 50;

/**
 * A search that is an id rather than words: a Pin & Pop id ("102829",
 * "#102829", "P&P 102829", "Pin & Pop #102829") or a PinHunt id
 * ("PHUK-10102829"). Pin & Pop pins are imported as PHUK-(10000000 + their
 * Pin & Pop id), so both resolve to an indexed pinhunt_id lookup. A bare
 * number also still matches titles (FiGPiN numbers: "Stitch (#1783)").
 * Null for anything else, which searches as words.
 */
export function idSearch(query: string): { pinhuntId: string; titleNumber?: string } | null {
  const q = query.trim();
  const phuk = /^phuk-(\d{8})$/i.exec(q);
  if (phuk) return { pinhuntId: `PHUK-${phuk[1]}` };
  const pnp = /^(?:(?:p\s*&\s*p|pin\s*(?:&|and)\s*pop)\s*)?#?\s*(\d{1,7})$/i.exec(q);
  if (!pnp) return null;
  const n = Number(pnp[1]);
  if (!n) return null;
  return { pinhuntId: `PHUK-${10000000 + n}`, titleNumber: String(n) };
}

/** Largest limit search_catalogue_pins_bounded (102) accepts. */
const BOUNDED_MAX_LIMIT = 1000;

/**
 * A search search_catalogue_pins_bounded (102) answers exactly as the default
 * path would: text or a character to match, a limit and no offset, and no
 * filter other than status, collection, character and includeArchived.
 */
export function canBoundSearch(tokens: string[], filters: PinFilters): boolean {
  if (!tokens.length && !filters.character?.trim()) return false;
  if (!filters.limit || filters.limit < 1 || filters.limit > BOUNDED_MAX_LIMIT || filters.offset) return false;
  return !filters.brand && !filters.category && !filters.edition && filters.isNewRelease === undefined
    && !filters.needsAnyImage && !filters.hasImage && !filters.verificationStatus;
}

/** PostgREST "function not found" (PGRST202), or Postgres undefined_function (42883). */
function isMissingFunction(error: { code?: string }): boolean {
  return error.code === 'PGRST202' || error.code === '42883';
}

const SELECT_PINS = `
  *,
  pin_characters(characters(name)),
  pin_categories(categories(name))
`.trim();

// ─── Options ──────────────────────────────────────────────────────────────────

export interface SupabasePinRepositoryOptions {
  /**
   * Inject an AI adapter to enable findPossibleMatches.
   * Omit in mobile contexts — route through POST /api/scan/identify instead.
   */
  aiAdapter?: AiMatchAdapter;
  /**
   * Service-role callers only (the API's Bulk Image Matcher). searchPins calls
   * with text or a character, a limit and only the status, collection and
   * archived filters go through search_catalogue_pins_bounded (migration 102),
   * which applies those filters, the ordering and the limit inside one query.
   * The default path (076) reads every word or character match first, which
   * drained the staging Disk IO budget on 5 Dec 2026. Falls back to the
   * default path while 102 is missing.
   */
  boundedSearch?: boolean;
}

// ─── Implementation ───────────────────────────────────────────────────────────

class SupabasePinRepository implements PinRepository {
  private readonly client: SupabaseClient<Database>;
  private readonly ai?: AiMatchAdapter;
  private readonly boundedSearch: boolean;

  constructor(
    client: SupabaseClient<Database>,
    options: SupabasePinRepositoryOptions = {},
  ) {
    this.client = client;
    this.ai = options.aiAdapter;
    this.boundedSearch = options.boundedSearch === true;
  }

  // ── Junction table helpers ──────────────────────────────────────────────

  private async upsertCharacters(pinUuid: string, names: string[]): Promise<void> {
    if (!names.length) return;
    // Ensure all characters exist in the lookup table
    await this.client
      .from('characters')
      .upsert(names.map(name => ({ name })), { onConflict: 'name', ignoreDuplicates: true });
    // Fetch UUIDs for this set of names
    const { data: rows } = await this.client
      .from('characters')
      .select('id')
      .in('name', names);
    if (!rows?.length) return;
    // Replace junction entries for this pin
    await this.client.from('pin_characters').delete().eq('pin_id', pinUuid);
    await this.client
      .from('pin_characters')
      .insert(rows.map(r => ({ pin_id: pinUuid, character_id: r.id })));
  }

  private async upsertCategories(pinUuid: string, names: string[]): Promise<void> {
    if (!names.length) return;
    await this.client
      .from('categories')
      .upsert(names.map(name => ({ name })), { onConflict: 'name', ignoreDuplicates: true });
    const { data: rows } = await this.client
      .from('categories')
      .select('id')
      .in('name', names);
    if (!rows?.length) return;
    await this.client.from('pin_categories').delete().eq('pin_id', pinUuid);
    await this.client
      .from('pin_categories')
      .insert(rows.map(r => ({ pin_id: pinUuid, category_id: r.id })));
  }

  // ── searchPins ─────────────────────────────────────────────────────────

  async searchPins(query: string, filters: PinFilters = {}): Promise<CataloguePin[]> {
    const { data } = await this.runSearch(query, filters, false);
    return data.map(rowToPin);
  }

  async searchPinsPage(
    query: string,
    filters: PinFilters = {},
  ): Promise<{ pins: CataloguePin[]; total: number }> {
    const { data, count } = await this.runSearch(query, filters, true);
    const pins = data.map(rowToPin);
    return { pins, total: count ?? pins.length };
  }

  /** True until the database says search_catalogue_pins (migration 076) doesn't exist. */
  private searchRpcAvailable = true;
  /** True until the database says catalogue_browse_search (migration 110) doesn't exist. */
  private browseSearchRpcAvailable = true;
  /** False once catalogue_browse_facets (109) turned out to be missing. */
  private browseFacetsRpcAvailable = true;
  /** False once get_recently_photographed_pins (131) turned out to be missing. */
  private recentPhotosRpcAvailable = true;
  /** True until the database says search_catalogue_pins_bounded (migration 102) doesn't exist. */
  private boundedRpcAvailable = true;
  /** True until the database says search_pins_similar_title (migration 105) is missing or not for this client. */
  private similarTitleRpcAvailable = true;

  async similarTitleIds(term: string, limit = 20): Promise<string[]> {
    const t = term.trim();
    if (!this.similarTitleRpcAvailable || t.length < 4 || t.length > 60) return [];
    const { data, error } = await this.client
      .rpc('search_pins_similar_title' as never, { p_term: t, p_limit: Math.max(1, Math.min(limit, 50)) } as never);
    if (error) {
      // Missing (not applied yet) or not granted to this client's role (service role only).
      if (isMissingFunction(error) || error.code === '42501') { this.similarTitleRpcAvailable = false; return []; }
      throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    }
    return ((data ?? []) as Array<{ pinhunt_id: string | null }>).map((r) => r.pinhunt_id).filter((id): id is string => !!id);
  }

  async searchSimilarTitles(term: string, limit = 20): Promise<CataloguePin[]> {
    return this.pinsInOrder(await this.similarTitleIds(term, limit));
  }

  /** getPinsByIds, keeping the order of `pinhuntIds`. */
  async pinsInOrder(pinhuntIds: string[]): Promise<CataloguePin[]> {
    const byId = new Map((await this.getPinsByIds(pinhuntIds)).map((p) => [p.id, p]));
    return pinhuntIds.map((id) => byId.get(id)).filter((p): p is CataloguePin => !!p);
  }

  /**
   * Text and character matching go through search_catalogue_pins (076) when
   * it exists: on the table, RLS stops Postgres using the trigram indexes
   * (075), which costs ~1.3 s a search at 116k pins. Without 076 (older
   * databases), the original table query runs instead.
   */
  private async runSearch(query: string, filters: PinFilters, withCount: boolean): Promise<{ data: PinRow[]; count: number | null }> {
    const tokens = searchTokens(query);
    if (!withCount && this.boundedSearch && this.boundedRpcAvailable && canBoundSearch(tokens, filters)) {
      const { data, error } = await this.client
        .rpc('search_catalogue_pins_bounded' as never, {
          p_tokens: tokens,
          p_character: filters.character?.trim() || null,
          p_status: filters.status || null,
          p_collection: filters.collection || null,
          p_include_archived: filters.includeArchived === true,
          p_limit: filters.limit,
        } as never)
        .select(SELECT_PINS);
      if (!error) return { data: (data ?? []) as unknown as PinRow[], count: null };
      if (!isMissingFunction(error)) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
      this.boundedRpcAvailable = false;
    }
    const useRpc = this.searchRpcAvailable && (tokens.length > 0 || Boolean(filters.character?.trim()));
    const q = await this.buildSearchQuery(query, filters, withCount, useRpc);
    if (!q) return { data: [], count: 0 };
    const { data, error, count } = await q;
    if (error && useRpc && isMissingFunction(error)) {
      this.searchRpcAvailable = false;
      return this.runSearch(query, filters, withCount);
    }
    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    return { data: (data ?? []) as unknown as PinRow[], count: count ?? null };
  }

  /** Shared filter/search query for searchPins and searchPinsPage; null = no possible matches. */
  private async buildSearchQuery(query: string, filters: PinFilters, withCount: boolean, useRpc = false) {
    const tokens = searchTokens(query);
    // Base rows. On the table, RLS restricts collectors to verified + searchable
    // pins (or ones they own). search_catalogue_pins applies that same rule
    // itself and does the text/character matching; every filter below still
    // applies on top of either base.
    // (Builders don't run until awaited, so building the table query is free.)
    const tableQuery = withCount
      ? this.client.from('pins').select(SELECT_PINS, { count: 'exact' })
      : this.client.from('pins').select(SELECT_PINS);
    let q = useRpc
      ? (this.client
          .rpc(
            'search_catalogue_pins' as never,
            { p_tokens: tokens, p_character: filters.character?.trim() || null } as never,
            withCount ? { count: 'exact' } : undefined,
          )
          .select(SELECT_PINS) as unknown as typeof tableQuery)
      : tableQuery;

    // Archived pins (catalogue_status='archived' and/or archived_at set —
    // retired legacy records, and catalogue-filler seed batches that were
    // marked for retirement) must never surface in normal discovery. This
    // is the single shared query path behind catalogue browse, search, and
    // character/category lookups, so filtering here covers all of them.
    // getPinById/getPinByPinhuntId/getPinsByIds intentionally do NOT apply
    // this, so a pin already referenced by a collection/trade/post still
    // resolves when loaded directly.
    if (!filters.includeArchived) {
      q = q.is('archived_at', null).or('catalogue_status.is.null,catalogue_status.neq.archived');
    }

    // Explicit status filter (e.g. to list pending_review pins with service role)
    if (filters.status) {
      q = q.eq('status', filters.status);
    }

    if (filters.verificationStatus) {
      q = q.eq('verification_status', filters.verificationStatus);
    }

    if (filters.brand) {
      const brands = Array.isArray(filters.brand) ? filters.brand : [filters.brand];
      q = q.in('brand', brands);
    }

    if (filters.collection) {
      q = q.eq('collection', filters.collection);
    }

    if (filters.edition) {
      q = q.ilike('edition_type', `%${filters.edition}%`);
    }

    if (filters.isNewRelease !== undefined) {
      q = q.eq('is_new_release', filters.isNewRelease);
    }

    if (filters.hasImage) {
      q = q.not('image_url', 'is', null);
    }

    if (filters.needsAnyImage) {
      q = q.or('needs_front_image.eq.true,needs_back_image.eq.true');
    }

    // Character filter: junction-table matches OR the enriched
    // all_characters text column, so imported character data is searchable
    // even for pins with no pin_characters rows.
    if (filters.character && !useRpc) {
      // PostgREST .or() syntax breaks on these characters inside patterns.
      const safe = filters.character.replace(/[,().]/g, ' ').trim();
      const { data: charRows } = await this.client
        .from('characters')
        .select('id')
        .ilike('name', `%${filters.character}%`);

      let junctionPinIds: string[] = [];
      if (charRows?.length) {
        const { data: pcRows } = await this.client
          .from('pin_characters')
          .select('pin_id')
          .in('character_id', charRows.map(r => r.id));
        junctionPinIds = [...new Set((pcRows ?? []).map(r => r.pin_id))];
      }

      // The enriched all_characters column covers the whole catalogue, so it
      // is the primary match path. Junction IDs are only added when the list
      // is small — inlining thousands of UUIDs would blow past URL limits.
      const MAX_INLINE_IDS = 150;
      const inlineIds = junctionPinIds.slice(0, MAX_INLINE_IDS);
      if (inlineIds.length > 0 && safe) {
        q = q.or(`id.in.(${inlineIds.join(',')}),all_characters.ilike.%${safe}%,main_character.ilike.%${safe}%`);
      } else if (inlineIds.length > 0) {
        q = q.in('id', inlineIds);
      } else if (safe) {
        q = q.or(`all_characters.ilike.%${safe}%,main_character.ilike.%${safe}%`);
      } else {
        return null;
      }
    }

    // Category filter: same pattern
    if (filters.category) {
      const { data: catRows } = await this.client
        .from('categories')
        .select('id')
        .ilike('name', `%${filters.category}%`);

      if (!catRows?.length) return null;

      const { data: pcRows } = await this.client
        .from('pin_categories')
        .select('pin_id')
        .in('category_id', catRows.map(r => r.id));

      if (!pcRows?.length) return null;
      q = q.in('id', [...new Set(pcRows.map(r => r.pin_id))]);
    }

    // Full-text search across title, brand, collection, character, alias and
    // subject fields. Multi-word queries are tokenised: every word must match
    // at least one field (chained .or() calls AND together), so e.g.
    // "2026 mystery" finds pins where "2026" and "mystery" match different fields.
    if (tokens.length && !useRpc) {
      for (const token of tokens) {
        q = q.or(
          `title.ilike.%${token}%,brand.ilike.%${token}%,collection.ilike.%${token}%,main_character.ilike.%${token}%,all_characters.ilike.%${token}%,search_aliases.ilike.%${token}%,normalised_series.ilike.%${token}%,main_subject.ilike.%${token}%,release_scope.ilike.%${token}%`,
        );
      }
    }

    if (filters.limit) q = q.limit(filters.limit);
    if (filters.offset) {
      q = q.range(filters.offset, filters.offset + (filters.limit ?? 50) - 1);
    }

    // Secondary key keeps paging stable when titles repeat.
    return q.order('title').order('id');
  }

  // ── getPinById / getPinByPinhuntId ─────────────────────────────────────

  async getPinById(pinhuntId: string): Promise<CataloguePin | null> {
    return this.getPinByPinhuntId(pinhuntId);
  }

  async getPinByPinhuntId(pinhuntId: string): Promise<CataloguePin | null> {
    const { data, error } = await this.client
      .from('pins')
      .select(SELECT_PINS)
      .eq('pinhunt_id', pinhuntId)
      .maybeSingle();

    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    if (!data) return null;
    return rowToPin(data as unknown as PinRow);
  }

  // ── getPinsByIds ───────────────────────────────────────────────────────

  async getPinsByIds(pinhuntIds: string[]): Promise<CataloguePin[]> {
    if (pinhuntIds.length === 0) return [];
    const out: CataloguePin[] = [];
    // Chunk to keep query URLs a safe size for large collections.
    for (let i = 0; i < pinhuntIds.length; i += 200) {
      const { data, error } = await this.client
        .from('pins')
        .select(SELECT_PINS)
        .in('pinhunt_id', pinhuntIds.slice(i, i + 200));
      if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
      out.push(...(data as unknown as PinRow[]).map(rowToPin));
    }
    return out;
  }

  // ── getCatalogueBrowseIndex ────────────────────────────────────────────

  async getCatalogueBrowseIndex(): Promise<CatalogueBrowsePin[]> {
    // RLS already limits non-admins to verified + searchable pins, but it
    // also lets owners read archived/unsearchable pins they hold — filter
    // those out explicitly so the browse list is the same for everyone.
    const PAGE = 1000;
    type BrowseRow = {
      pinhunt_id: string; title: string; collection: string | null;
      normalised_series: string | null; brand: string | null;
      release_year: number | null; edition_type: string | null;
      image_url: string | null; main_character: string | null;
      all_characters: string | null;
    };
    const rows: BrowseRow[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client
        .from('pins')
        .select('pinhunt_id, title, collection, normalised_series, brand, release_year, edition_type, image_url, main_character, all_characters')
        .eq('verification_status', 'verified')
        .is('archived_at', null)
        .or('catalogue_status.is.null,catalogue_status.neq.archived')
        .or('is_searchable.is.null,is_searchable.eq.true')
        .order('collection')
        .order('title')
        .order('pinhunt_id')
        .range(from, from + PAGE - 1);
      if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
      const page = (data ?? []) as unknown as BrowseRow[];
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows.map(r => ({
      id: r.pinhunt_id,
      title: r.title,
      setName: r.collection || r.normalised_series || 'Uncategorised',
      brand: r.brand ?? undefined,
      releaseYear: r.release_year ?? undefined,
      edition: r.edition_type ?? undefined,
      imageUrl: r.image_url ?? undefined,
      mainCharacter: r.main_character ?? undefined,
      allCharacters: r.all_characters ?? undefined,
    }));
  }

  async getCatalogueBrowsePage(p: CatalogueBrowsePageQuery): Promise<{ rows: CatalogueBrowsePin[]; total: number | null }> {
    const cols = 'pinhunt_id, title, collection, normalised_series, brand, release_year, edition_type, image_url, main_character, all_characters';
    // A Pin & Pop or PinHunt id is a lookup, not words.
    const byId = idSearch(p.query ?? '');
    // At most the 50 words 110's search reads (it also stops at 100 characters).
    const tokens = byId ? [] : searchTokens(p.query ?? '').slice(0, BROWSE_SEARCH_MAX_WORDS);
    // An exact count of the whole catalogue reads every row (~117k) and can
    // pass the statement timeout; 'estimated' lets PostgREST use the planner.
    const count = p.withCount ? { count: p.withCount === 'estimated' ? ('estimated' as const) : ('exact' as const) } : undefined;
    // A typed search goes through catalogue_browse_search (110): forgiving
    // word matching, with best-match scores. Without 110 it goes through
    // search_catalogue_pins (076, exact words), and without 076 the table.
    // Both functions do the text matching as the owner, because RLS stops
    // the trigram indexes being used on the table.
    type Source = 'ranked' | 'exact' | 'table';
    const build = (source: Source) => {
      // (Builders don't run until awaited, so building the table query is free.)
      const tableQuery = this.client.from('pins').select(cols, count);
      let q = source === 'ranked'
        ? (this.client
            .rpc('catalogue_browse_search' as never, { p_tokens: tokens } as never, count)
            .select(cols) as unknown as typeof tableQuery)
        : source === 'exact'
          ? (this.client
              .rpc('search_catalogue_pins' as never, { p_tokens: tokens, p_character: null } as never, count)
              .select(cols) as unknown as typeof tableQuery)
          : tableQuery;
      q = q
        .eq('verification_status', 'verified')
        .is('archived_at', null)
        .or('catalogue_status.is.null,catalogue_status.neq.archived')
        .or('is_searchable.is.null,is_searchable.eq.true');
      if (source === 'table') {
        for (const token of tokens) {
          q = q.or(
            `title.ilike.%${token}%,brand.ilike.%${token}%,collection.ilike.%${token}%,main_character.ilike.%${token}%,all_characters.ilike.%${token}%,search_aliases.ilike.%${token}%,normalised_series.ilike.%${token}%,main_subject.ilike.%${token}%,release_scope.ilike.%${token}%`,
          );
        }
      }
      if (byId) {
        q = byId.titleNumber
          ? q.or(`pinhunt_id.eq.${byId.pinhuntId},title.ilike.%${byId.titleNumber}%`)
          : q.eq('pinhunt_id', byId.pinhuntId);
      }
      if (p.setName !== undefined) q = q.eq('collection', p.setName);
      if (p.uncategorised === true) q = q.eq('collection', '');
      if (p.uncategorised === false) q = q.neq('collection', '');
      if (p.year) q = q.eq('release_year', p.year);
      if (p.edition) q = q.eq('edition_type', p.edition);
      if (p.editions?.length) q = q.in('edition_type', p.editions);
      const maker = makerOrFilter(p.maker);
      if (maker) q = q.or(maker);
      let ordered;
      if (p.sort === 'newest') {
        ordered = q.order('pinhunt_id', { ascending: false });
      } else if (source === 'ranked') {
        // Best match first, keeping each set whole (the app pages per set):
        // the set holding the closest pin first, then the closest pins in it.
        // set_rank is the same for every pin of a set, so a set's pins stay
        // together, and pinhunt_id last keeps the order total for paging.
        ordered = q
          .order('set_rank' as never, { ascending: false })
          .order('collection')
          .order('match_rank' as never, { ascending: false })
          .order('title')
          .order('pinhunt_id');
      } else {
        ordered = q.order('collection').order('title').order('pinhunt_id');
      }
      return ordered.range(p.offset, p.offset + p.limit - 1);
    };

    const sources: Source[] = tokens.length === 0
      ? ['table']
      : [
          ...(this.browseSearchRpcAvailable ? (['ranked'] as const) : []),
          ...(this.searchRpcAvailable ? (['exact'] as const) : []),
          'table',
        ];
    let res = await build(sources[0]);
    for (let i = 0; res.error && isMissingFunction(res.error) && i < sources.length - 1; i++) {
      if (sources[i] === 'ranked') this.browseSearchRpcAvailable = false;
      if (sources[i] === 'exact') this.searchRpcAvailable = false;
      res = await build(sources[i + 1]);
    }
    if (res.error) throw new PinRepositoryError('UPSTREAM_ERROR', res.error.message, res.error);
    type BrowseRow = {
      pinhunt_id: string; title: string; collection: string | null;
      normalised_series: string | null; brand: string | null;
      release_year: number | null; edition_type: string | null;
      image_url: string | null; main_character: string | null;
      all_characters: string | null;
    };
    const rows = ((res.data ?? []) as unknown as BrowseRow[]).map(r => ({
      id: r.pinhunt_id,
      title: r.title,
      setName: r.collection || 'Uncategorised',
      brand: r.brand ?? undefined,
      releaseYear: r.release_year ?? undefined,
      edition: r.edition_type ?? undefined,
      imageUrl: r.image_url ?? undefined,
      mainCharacter: r.main_character ?? undefined,
      allCharacters: r.all_characters ?? undefined,
    }));
    return { rows, total: res.count ?? null };
  }

  // ── getCatalogueBrowseFacets ───────────────────────────────────────────

  async getCatalogueBrowseFacets(q: CatalogueBrowseFacetsQuery): Promise<CatalogueBrowseFacets | null> {
    if (!this.browseFacetsRpcAvailable) return null;
    const editions = q.editions?.filter(Boolean) ?? [];
    const { data, error, status } = await this.client.rpc('catalogue_browse_facets' as never, {
      // The same words as the page (getCatalogueBrowsePage), so the counts
      // agree with the list: the function bounds them itself (110: the first
      // 100 characters and 8 words; 109: the first 8 words). At most 20 editions.
      p_tokens: searchTokens(q.query ?? '').slice(0, BROWSE_SEARCH_MAX_WORDS),
      p_set: q.setName ?? null,
      p_year: q.year ?? null,
      p_editions: editions.length ? editions.slice(0, 20) : null,
    } as never);
    if (error) {
      // Not applied yet (PGRST202 / 42883 / 404): the app keeps its fixed lists.
      if (isMissingFunction(error) || status === 404) {
        this.browseFacetsRpcAvailable = false;
        return null;
      }
      throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    }
    return parseCatalogueBrowseFacets(data);
  }

  // ── getRecentlyPhotographedPins ────────────────────────────────────────

  async getRecentlyPhotographedPins(q: { offset: number; limit: number }): Promise<CatalogueBrowsePin[] | null> {
    if (!this.recentPhotosRpcAvailable) return null;
    const { data, error, status } = await this.client.rpc('get_recently_photographed_pins' as never, {
      p_offset: Math.max(0, Math.floor(q.offset)),
      p_limit: Math.min(61, Math.max(1, Math.floor(q.limit))),
    } as never);
    if (error) {
      // Not applied yet (PGRST202 / 42883 / 404): Home keeps the newest pins.
      if (isMissingFunction(error) || status === 404) {
        this.recentPhotosRpcAvailable = false;
        return null;
      }
      throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    }
    type Row = { pinhunt_id: string; title: string; collection: string | null; brand: string | null; image_url: string | null };
    return ((data ?? []) as unknown as Row[]).map(r => ({
      id: r.pinhunt_id,
      title: r.title,
      setName: r.collection || 'Uncategorised',
      brand: r.brand ?? undefined,
      imageUrl: r.image_url ?? undefined,
    }));
  }

  // ── getSetSummaries ────────────────────────────────────────────────────

  async getSetSummaries(names?: string[]): Promise<PinSetSummary[]> {
    // The catalogue has ~13k sets and PostgREST returns at most 1000 rows a
    // request, so either look up the named sets or page through all of them.
    const PAGE = 1000;
    const NAMES_PER_REQUEST = 40; // names go in the URL
    const rows: unknown[] = [];
    if (names) {
      const wanted = [...new Set(names.filter(Boolean))];
      for (let i = 0; i < wanted.length; i += NAMES_PER_REQUEST) {
        const { data, error } = await this.client
          .from('pin_sets' as never)
          .select('*')
          .in('set_name', wanted.slice(i, i + NAMES_PER_REQUEST))
          .order('set_name');
        if (error) return []; // table may not exist yet — sets are optional metadata
        rows.push(...((data ?? []) as unknown[]));
      }
    } else {
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await this.client
          .from('pin_sets' as never)
          .select('*')
          .order('set_name')
          .order('id')
          .range(from, from + PAGE - 1);
        if (error) return [];
        const page = (data ?? []) as unknown[];
        rows.push(...page);
        if (page.length < PAGE) break;
      }
    }
    const data = rows;
    type SetRow = {
      id: string; normalised_series: string; set_name: string;
      collection_name: string | null; programme: string | null;
      release_year: number | null; scope: string | null;
      collection_type: string | null; expected_pin_count: number | null;
      released_pin_count: number; is_complete: boolean;
      source_url: string | null; validation_status: string | null;
    };
    return ((data ?? []) as unknown as SetRow[]).map((r) => ({
      id: r.id,
      normalisedSeries: r.normalised_series,
      setName: r.set_name,
      collectionName: r.collection_name ?? undefined,
      programme: r.programme ?? undefined,
      releaseYear: r.release_year ?? undefined,
      scope: r.scope ?? undefined,
      collectionType: r.collection_type ?? undefined,
      expectedPinCount: r.expected_pin_count ?? undefined,
      releasedPinCount: r.released_pin_count,
      isComplete: r.is_complete,
      sourceUrl: r.source_url ?? undefined,
      validationStatus: r.validation_status ?? undefined,
    }));
  }

  async getAllSetNames(): Promise<string[]> {
    const PAGE = 1000;
    const names = new Set<string>();
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client
        .from('pin_sets' as never)
        .select('set_name')
        .order('set_name')
        .order('id')
        .range(from, from + PAGE - 1);
      if (error) return [...names];
      const page = (data ?? []) as unknown as Array<{ set_name: string }>;
      for (const r of page) if (r.set_name) names.add(r.set_name);
      if (page.length < PAGE) break;
    }
    return [...names];
  }

  // ── getPinsBySeries ────────────────────────────────────────────────────

  async getPinsBySeries(series: string): Promise<CataloguePin[]> {
    const { data, error } = await this.client
      .from('pins')
      .select(SELECT_PINS)
      .eq('collection', series)
      .is('archived_at', null)
      .or('catalogue_status.is.null,catalogue_status.neq.archived')
      .order('title');

    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    return (data as unknown as PinRow[]).map(rowToPin);
  }

  // ── getPinsByCharacter ─────────────────────────────────────────────────

  async getPinsByCharacter(character: string): Promise<CataloguePin[]> {
    return this.searchPins('', { character });
  }

  // ── getPinsByCategory ──────────────────────────────────────────────────

  async getPinsByCategory(category: string): Promise<CataloguePin[]> {
    return this.searchPins('', { category });
  }

  // ── getDistinctFieldValues ─────────────────────────────────────────────

  async getDistinctFieldValues(
    field: 'brand' | 'collection',
    search?: string,
    limit = 25,
  ): Promise<string[]> {
    // PostgREST has no DISTINCT, so page through the (sorted) column and
    // dedupe client-side. With a search term the scan is narrow; without one
    // we cap the scan to keep it bounded.
    const PAGE = 1000;
    const MAX_SCAN = 10000;
    const seen = new Set<string>();
    const values: string[] = [];

    for (let offset = 0; offset < MAX_SCAN; offset += PAGE) {
      let q = this.client
        .from('pins')
        .select(field)
        .not(field, 'is', null)
        .is('archived_at', null)
        .or('catalogue_status.is.null,catalogue_status.neq.archived')
        .order(field)
        .range(offset, offset + PAGE - 1);

      if (search?.trim()) {
        q = q.ilike(field, `%${search.trim()}%`);
      }

      const { data, error } = await q;
      if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);

      for (const row of (data ?? []) as unknown as Array<Record<string, string | null>>) {
        const v = row[field]?.trim();
        if (v && !seen.has(v.toLowerCase())) {
          seen.add(v.toLowerCase());
          values.push(v);
          if (values.length >= limit) return values;
        }
      }

      if (!data || data.length < PAGE) break;
    }

    return values;
  }

  // ── countMissingImages ────────────────────────────────────────────────

  async countMissingImages(): Promise<MissingImageCounts> {
    const head = () =>
      this.client.from('pins').select('id', { count: 'exact', head: true });

    const [front, back, any, total] = await Promise.all([
      head().or('needs_front_image.eq.true'),
      head().or('needs_back_image.eq.true'),
      head().or('needs_front_image.eq.true,needs_back_image.eq.true'),
      head(),
    ]);

    const err = front.error ?? back.error ?? any.error ?? total.error;
    if (err) {
      throw new PinRepositoryError('UPSTREAM_ERROR', `countMissingImages failed: ${err.message}`);
    }

    return {
      missingFront: front.count ?? 0,
      missingBack:  back.count ?? 0,
      missingAny:   any.count ?? 0,
      totalPins:    total.count ?? 0,
    };
  }

  // ── Catalogue-data provenance / attribution ─────────────────────────────

  /**
   * Resolves a pin's catalogue_source (e.g. "collectible_pintrader") to its
   * public display name via the catalogue_sources registry. Returns null for
   * an unregistered/unknown source — callers must not invent a name.
   */
  async getCatalogueSourceDisplayName(sourceId: string): Promise<string | null> {
    const { data, error } = await this.client
      // catalogue_sources (migration 037) predates the generated Database
      // types below — see database.types.ts for the hand-added entry.
      .from('catalogue_sources')
      .select('display_name')
      .eq('id', sourceId)
      .maybeSingle();

    if (error || !data) return null;
    return (data as { display_name: string }).display_name;
  }

  async getCatalogueSourceAttribution(sourceId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('catalogue_sources')
      .select('display_name, attribution_text')
      .eq('id', sourceId)
      .maybeSingle();

    if (error || !data) return null;
    const row = data as { display_name: string; attribution_text: string | null };
    return row.attribution_text?.trim() || `Pin data · ${row.display_name}`;
  }

  async getPhotoCredit(imageUrl: string): Promise<string | null> {
    if (!imageUrl) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any)
      .from('pin_images')
      .select('attribution_text')
      .eq('image_url', imageUrl)
      .eq('status', 'approved')
      .eq('public_display_allowed', true)
      .not('attribution_text', 'is', null)
      .limit(1)
      .maybeSingle();
    // Before migration 092 the column doesn't exist: no credit.
    if (error || !data) return null;
    const text = (data as { attribution_text: string | null }).attribution_text?.trim();
    return text || null;
  }

  // ── createPin ─────────────────────────────────────────────────────────

  async createPin(input: CreatePinInput): Promise<CataloguePin> {
    const row = {
      pinhunt_id: input.pinhuntId,
      title: input.title,
      brand: input.brand,
      collection: input.collection,
      release_date: input.releaseDate ?? null,
      release_year: input.releaseYear ?? null,
      retail_price: input.retailPriceGBP ?? null,
      currency: input.currency ?? 'GBP',
      limited_edition_size: input.limitedEditionSize ?? null,
      estimated_value_gbp: input.estimatedValueGBP ?? null,
      description: input.description ?? null,
      is_new_release: input.isNewRelease ?? false,
      origin: input.origin ?? null,
      edition_type: input.edition ?? null,
      image_url: input.imageUrl ?? null,
      back_image_url: input.backImageUrl ?? null,
      external_identifiers: input.externalIdentifiers ?? {},
      verification_status: input.verificationStatus ?? 'needs_source_verification',
      status: (input.status ?? 'active') as CataloguePinStatus,
      is_user_submitted: Boolean(input.submittedBy),
      submitted_by: input.submittedBy ?? null,
      catalogue_source: input.catalogueSource ?? 'pinhunt_import',
    };

    const { data, error } = await this.client
      .from('pins')
      .upsert(row, { onConflict: 'pinhunt_id' })
      .select('id, pinhunt_id')
      .single();

    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);

    const pinUuid = (data as { id: string }).id;

    // Manage junction tables
    await this.upsertCharacters(pinUuid, input.characters ?? []);
    await this.upsertCategories(pinUuid, input.categories ?? []);

    // Re-fetch with joins to return the full domain object
    const pin = await this.getPinByPinhuntId(input.pinhuntId);
    if (!pin) throw new PinRepositoryError('UPSTREAM_ERROR', 'Pin not found after insert');
    return pin;
  }

  // ── updatePin ─────────────────────────────────────────────────────────

  async setPinImageIfCurrent(pinhuntId: string, imageUrl: string | null, expected: string | null): Promise<boolean> {
    const base = this.client
      .from('pins')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update({ image_url: imageUrl, needs_front_image: imageUrl === null } as any)
      .eq('pinhunt_id', pinhuntId);
    // "No photo" is null or an empty string.
    const guarded = expected === null ? base.or('image_url.is.null,image_url.eq.') : base.eq('image_url', expected);
    const { data, error } = await guarded.select('pinhunt_id');
    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    return (data ?? []).length > 0;
  }

  async updatePin(pinhuntId: string, input: UpdatePinInput): Promise<CataloguePin> {
    const updates: Record<string, unknown> = {};

    if (input.title !== undefined) updates.title = input.title;
    if (input.brand !== undefined) updates.brand = input.brand;
    if (input.collection !== undefined) updates.collection = input.collection;
    if (input.releaseDate !== undefined) updates.release_date = input.releaseDate;
    if (input.releaseYear !== undefined) updates.release_year = input.releaseYear;
    if (input.retailPriceGBP !== undefined) updates.retail_price = input.retailPriceGBP;
    if (input.currency !== undefined) updates.currency = input.currency;
    if (input.limitedEditionSize !== undefined) updates.limited_edition_size = input.limitedEditionSize;
    if (input.estimatedValueGBP !== undefined) updates.estimated_value_gbp = input.estimatedValueGBP;
    if (input.description !== undefined) updates.description = input.description;
    if (input.isNewRelease !== undefined) updates.is_new_release = input.isNewRelease;
    if (input.origin !== undefined) updates.origin = input.origin;
    if (input.edition !== undefined) updates.edition_type = input.edition;
    if (input.imageUrl !== undefined) updates.image_url = input.imageUrl;
    if (input.backImageUrl !== undefined) updates.back_image_url = input.backImageUrl;
    if (input.verificationStatus !== undefined) updates.verification_status = input.verificationStatus;
    if (input.status !== undefined) updates.status = input.status;
    if (input.catalogueSource !== undefined) updates.catalogue_source = input.catalogueSource;
    if (input.catalogueUpdatedAt !== undefined) updates.catalogue_updated_at = input.catalogueUpdatedAt;
    if (input.needsFrontImage !== undefined) updates.needs_front_image = input.needsFrontImage;
    if (input.needsBackImage  !== undefined) updates.needs_back_image  = input.needsBackImage;

    // Merge external_identifiers rather than overwriting
    if (input.externalIdentifiers !== undefined) {
      const { data: existing } = await this.client
        .from('pins')
        .select('external_identifiers')
        .eq('pinhunt_id', pinhuntId)
        .single();
      updates.external_identifiers = {
        ...((existing?.external_identifiers ?? {}) as Record<string, unknown>),
        ...input.externalIdentifiers,
      };
    }

    if (Object.keys(updates).length > 0) {
      const { data: pinData, error } = await this.client
        .from('pins')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .update(updates as any)
        .eq('pinhunt_id', pinhuntId)
        .select('id')
        .single();

      if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
      if (!pinData) throw new PinRepositoryError('NOT_FOUND', `Pin not found: ${pinhuntId}`);

      const pinUuid = (pinData as { id: string }).id;

      // Update junction tables only when explicitly provided
      if (input.characters !== undefined) {
        await this.upsertCharacters(pinUuid, input.characters);
      }
      if (input.categories !== undefined) {
        await this.upsertCategories(pinUuid, input.categories);
      }
    }

    const pin = await this.getPinByPinhuntId(pinhuntId);
    if (!pin) throw new PinRepositoryError('NOT_FOUND', `Pin not found: ${pinhuntId}`);
    return pin;
  }

  // ── deletePin ─────────────────────────────────────────────────────────

  async deletePin(pinhuntId: string): Promise<void> {
    const { data, error } = await this.client
      .from('pins')
      .delete()
      .eq('pinhunt_id', pinhuntId)
      .select('id');

    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    if (!data?.length) throw new PinRepositoryError('NOT_FOUND', `Pin not found: ${pinhuntId}`);

    // Best-effort cleanup of catalogue images. The DB record is already gone;
    // a storage failure must never surface to the caller — just log it.
    try {
      const { error: storageError } = await this.client.storage
        .from('pin-catalogue')
        .remove([
          `pins/${pinhuntId}/front.jpg`,
          `pins/${pinhuntId}/back.jpg`,
          // The front photo's small copies (api-server services/catalogueThumbs.ts, #40).
          `thumbs/256/pins/${pinhuntId}/front.jpg`,
          `thumbs/512/pins/${pinhuntId}/front.jpg`,
        ]);
      if (storageError) {
        console.warn(`[pin-repository] Failed to remove catalogue images for ${pinhuntId}: ${storageError.message}`);
      }
    } catch (e) {
      console.warn(`[pin-repository] Failed to remove catalogue images for ${pinhuntId}:`, e);
    }
  }

  // ── submitMissingPin ──────────────────────────────────────────────────

  async submitMissingPin(input: SubmitMissingPinInput): Promise<CataloguePin> {
    // Auto-generate a temporary pinhunt_id for the pending submission.
    // A moderator assigns the final PHUK-XXXXXXXX ID on approval.
    const tempId = `PHUK-SUB-${Date.now()}`;

    const row = {
      pinhunt_id: tempId,
      title: input.title,
      brand: input.brand,
      collection: input.collection,
      release_date: null,
      release_year: null,
      retail_price: null,
      currency: 'GBP',
      limited_edition_size: null,
      estimated_value_gbp: null,
      description: input.description ?? null,
      is_new_release: false,
      origin: input.origin ?? null,
      edition_type: input.edition ?? null,
      image_url: input.imageUrl ?? null,
      back_image_url: null,
      external_identifiers: input.externalIdentifiers ?? {},
      verification_status: 'verified' as const,
      status: 'active' as const,
      is_user_submitted: true,
      submitted_by: input.submittedBy ?? null,
      catalogue_source: 'user_submission',
    };

    const { data, error } = await this.client
      .from('pins')
      .insert(row)
      .select('id, pinhunt_id')
      .single();

    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);

    const pinUuid = (data as { id: string; pinhunt_id: string }).id;
    const pinhuntId = (data as { id: string; pinhunt_id: string }).pinhunt_id;

    await this.upsertCharacters(pinUuid, input.characters ?? []);
    await this.upsertCategories(pinUuid, input.categories ?? []);

    const pin = await this.getPinByPinhuntId(pinhuntId);
    if (!pin) throw new PinRepositoryError('UPSTREAM_ERROR', 'Submission not found after insert');
    return pin;
  }

  // ── findPossibleMatches ────────────────────────────────────────────────

  async findPossibleMatches(imageBase64: string, mimeType = 'image/jpeg'): Promise<PinMatch[]> {
    if (!this.ai) {
      throw new PinRepositoryError(
        'AI_ADAPTER_REQUIRED',
        'findPossibleMatches requires an AiMatchAdapter. ' +
          'On mobile, route scan requests through POST /api/scan/identify instead.',
      );
    }

    const catalogue = await this.searchPins('', { limit: 500 });
    if (catalogue.length === 0) return [];

    const rawMatches = await this.ai.identifyFromCatalogue(imageBase64, mimeType, catalogue);

    return rawMatches
      .map(m => {
        const pin = catalogue.find(p => p.id === m.pinId);
        if (!pin) return null;
        return { pin, confidence: m.confidence, reasoning: m.reasoning } as PinMatch;
      })
      .filter(Boolean) as PinMatch[];
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────
// Overloaded to accept either a pre-built SupabaseClient (preferred for the
// Expo app, which uses a singleton) or a url + key pair (api-server / scripts).

export function createSupabasePinRepository(
  client: SupabaseClient,
  options?: SupabasePinRepositoryOptions,
): PinRepository;
export function createSupabasePinRepository(
  supabaseUrl: string,
  supabaseKey: string,
  options?: SupabasePinRepositoryOptions,
): PinRepository;
export function createSupabasePinRepository(
  clientOrUrl: SupabaseClient | string,
  keyOrOptions?: string | SupabasePinRepositoryOptions,
  options?: SupabasePinRepositoryOptions,
): PinRepository {
  if (typeof clientOrUrl === 'string') {
    const client = createClient<Database>(clientOrUrl, keyOrOptions as string);
    return new SupabasePinRepository(client, options);
  }
  return new SupabasePinRepository(
    clientOrUrl as SupabaseClient<Database>,
    keyOrOptions as SupabasePinRepositoryOptions | undefined,
  );
}
