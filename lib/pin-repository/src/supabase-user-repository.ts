import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { IUserPinRepository } from './user-repository';
import { PinRepositoryError } from './repository';
import { homeMarketFromCountry, SUSPENSION_REASON_MAX } from './types';
import { safeDisplayName } from './display-name';
import { coveragePageLocal, coverageSetTotalsLocal, coverageSummaryLocal } from './coverage-filter';
import * as communityPrices from './community-prices';
import * as ageConfirmation from './age-confirmation';
import * as pinLocations from './pin-locations';
import * as pinEvents from './events';
import type { PinEvent, PinEventInput } from './events';
import type { CollectionPlace, PinLocation, PinLocationInput, PlaceInput } from './pin-locations';
import type { CommunityPrice, MyPinPrice, PriceCurrency } from './community-prices';
import type {
  AddUserPinInput,
  ContactPreferences,
  ListSharing,
  MarkTradePostedInput,
  ProblemTrade,
  AdminReviewInput,
  CataloguePin,
  CommunityPost,
  CommunityPostType,
  Conversation,
  ConversationMessage,
  CreateCommunityPostInput,
  UpdateCommunityPostInput,
  CreateExternalSaleListingInput,
  CreatePinSubmissionInput,
  PinSubmissionMetadataInput,
  SubmissionAiIdentification,
  DuplicateCandidate,
  DuplicateCandidateResult,
  EditionType,
  ExternalIdentifiers,
  ExternalSaleListing,
  ForTradeInventoryItem,
  CollectorForTradePin,
  WallPhoto,
  WallPhotoDetail,
  AddWallPhotoInput,
  WallPhotoSocial,
  WallPhotoComment,
  WallFeedItem,
  WallActivityItem,
  ReportedWallContent,
  GetAllSubmissionsInput,
  GetForTradeInventoryInput,
  GetNearbyCollectorsInput,
  GetPotentialTradesInput,
  NearbyCollector,
  PinSubmission,
  PinSubmissionStatus,
  PostComment,
  PostReport,
  PostReportSummary,
  CommentReport,
  ReportedComment,
  ReportUserInput,
  UserBlock,
  UserReport,
  UserSuspension,
  ReportedMessageView,
  CatalogueImageCoverage,
  CoveragePage,
  CoveragePageQuery,
  CoverageSort,
  CoverageFacets,
  CoverageFacetKey,
  CoverageSummary,
  CatalogueImageSource,
  ContributedPinImage,
  ContributedImageReason,
  ContributedImageStatus,
  CreateContributedImageInput,
  FeatureAudience,
  FeatureFlag,
  FeatureKey,
  MyAccess,
  UserAccess,
  ReviewContributedImageInput,
  PinAndPopReference,
  PotentialTradePin,
  Profile,
  PublicProfile,
  SearchCollectorsInput,
  SendConversationMessageInput,
  StartConversationInput,
  CreateTradeRatingInput,
  Trade,
  TradeItem,
  TradeItemInput,
  TradeChatEvent,
  TradeMessage,
  TraderProfile,
  TradeRating,
  UpdateExternalSaleListingInput,
  UpdatePinSubmissionInput,
  UpdateProfileInput,
  UpdateUserPinInput,
  UserPin,
} from './types';
import type { Database, Json } from './database.types';

// crypto.randomUUID() is not available in all React Native runtimes, so pin
// submission IDs use a simple RFC 4122 v4 generator instead.
/** A get_catalogue_image_coverage (048) or catalogue_coverage_page (077) row. */
function coverageRowFromDb(row: Record<string, unknown>): CatalogueImageCoverage {
  return {
    pinhuntId: row.pinhunt_id as string,
    title: row.title as string,
    setName: (row.set_name as string | null) ?? 'Uncategorised',
    releaseYear: (row.release_year as number | null) ?? undefined,
    editionType: (row.edition_type as string | null) ?? undefined,
    imageUrl: (row.image_url as string | null) ?? undefined,
    imageSource: (row.image_source as CatalogueImageSource) ?? null,
    pendingCount: (row.pending_count as number | null) ?? 0,
    myStatus: (row.my_status as ContributedImageStatus | null) ?? undefined,
    origin: (row.origin as string | null) ?? undefined,
    mainCharacter: (row.main_character as string | null) ?? undefined,
    allCharacters: (row.all_characters as string | null) ?? undefined,
    catalogueSource: (row.catalogue_source as string | null) ?? undefined,
    needsBackImage: (row.needs_back_image as boolean | null) ?? undefined,
    missingFields: (row.missing_fields as string[] | null) ?? undefined,
  };
}

function coveragePageFromDb(data: unknown, sort: CoverageSort): CoveragePage {
  const rows = (data ?? []) as Record<string, unknown>[];
  return { rows: rows.map(coverageRowFromDb), total: rows.length ? Number(rows[0].total ?? rows.length) : 0, sort };
}

function generateSubmissionId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Postgres unique_violation: the row already exists. */
const UNIQUE_VIOLATION = '23505';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─── Row → domain mappers ─────────────────────────────────────────────────────

function rowToUserReport(row: Record<string, unknown>): UserReport {
  const messageId = (row.message_id as string | null) ?? undefined;
  return {
    id: row.id as string,
    target: messageId ? 'message' : 'profile',
    reporterId: (row.reporter_id as string | null) ?? '',
    reportedUserId: (row.reported_user_id as string | null) ?? '',
    messageId,
    reason: (row.reason as string | null) ?? undefined,
    createdAt: row.created_at as string,
  };
}

function rowToUserPin(row: Record<string, unknown>): UserPin {
  const pinRow = row.pins as Record<string, unknown> | null;
  const pinCharacters = pinRow?.pin_characters as Array<{ characters: { name: string } }> | null;
  const pinCategories = pinRow?.pin_categories as Array<{ categories: { name: string } }> | null;

  const pin: CataloguePin | undefined = pinRow
    ? {
        id: pinRow.pinhunt_id as string,
        title: pinRow.title as string,
        brand: pinRow.brand as string,
        collection: pinRow.collection as string,
        characters: pinCharacters?.map(pc => pc.characters.name) ?? [],
        categories: pinCategories?.map(pc => pc.categories.name) ?? [],
        imageUrl: (pinRow.image_url as string | null) ?? undefined,
        backImageUrl: (pinRow.back_image_url as string | null) ?? undefined,
        estimatedValueGBP: (pinRow.estimated_value_gbp as number | null) ?? undefined,
        retailPriceGBP: (pinRow.retail_price as number | null) ?? undefined,
        edition: (pinRow.edition_type as string | null) ?? undefined,
        origin: (pinRow.origin as string | null) ?? undefined,
        isNewRelease: (pinRow.is_new_release as boolean) ?? false,
        externalIdentifiers: (pinRow.external_identifiers as ExternalIdentifiers) ?? {},
        status: (pinRow.status as CataloguePin['status']) ?? 'active',
        isUserSubmitted: (pinRow.is_user_submitted as boolean) ?? false,
      }
    : undefined;

  return {
    id: row.id as string,
    userId: row.user_id as string,
    pinId: row.pin_id as string,
    pinhuntId: pin?.id ?? '',
    pin,
    status: row.status as UserPin['status'],
    quantity: (row.quantity as number | null) ?? 1,
    acquiredDate: (row.acquired_date as string | null) ?? undefined,
    purchasePriceGBP: (row.purchase_price_gbp as number | null) ?? undefined,
    currentValueGBP: (row.current_value_gbp as number | null) ?? undefined,
    notes: (row.notes as string | null) ?? undefined,
    condition: (row.condition as UserPin['condition']) ?? undefined,
    isFavourite: (row.is_favourite as boolean) ?? false,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function rowToProfile(row: Record<string, unknown>): Profile {
  return {
    id: row.id as string,
    username: (row.username as string | null) ?? undefined,
    displayName: safeDisplayName(row.display_name),
    avatarUrl: (row.avatar_url as string | null) ?? undefined,
    bio: (row.bio as string | null) ?? undefined,
    location: (row.location as string | null) ?? undefined,
    tradingRegion: (row.trading_region as string | null) ?? undefined,
    internationalTradingEnabled: (row.international_trading_enabled as boolean) ?? false,
    allowTradeRequests: (row.allow_trade_requests as boolean) ?? true,
    allowMessages: (row.allow_messages as boolean) ?? true,
    profileVisibility: ((row.profile_visibility as string) ?? 'public') as Profile['profileVisibility'],
    isAdmin: (row.is_admin as boolean) ?? false,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    // ── Migration 007: local discovery ──────────────────────────────────────
    town: (row.town as string | null) ?? undefined,
    county: (row.county as string | null) ?? undefined,
    country: (row.country as string | null) ?? undefined,
    // approx_lat/lng are column-revoked for the authenticated role (migration 008)
    // and must never be read by client code. has_location_set is a safe boolean
    // kept in sync by a DB trigger (sync_has_location_set).
    hasLocationSet: (row.has_location_set as boolean) ?? false,
    postcode: (row.postcode as string | null) ?? undefined,
    nearbyDiscoveryEnabled: (row.nearby_discovery_enabled as boolean) ?? false,
    preferredRadiusMiles: (row.preferred_radius_miles as number) ?? 25,
    openToLocalTrades: (row.open_to_local_trades as boolean) ?? false,
    openToPostalTrades: (row.open_to_postal_trades as boolean) ?? false,
    happyToTravel: (row.happy_to_travel as boolean) ?? false,
    // Migration 068; worked out from country until it's applied.
    homeMarket: row.home_market === 'US' || row.home_market === 'UK'
      ? row.home_market
      : homeMarketFromCountry(row.country as string | null),
  };
}

function rowToPublicProfile(row: Record<string, unknown>): PublicProfile {
  return {
    id: row.id as string,
    username: row.username as string,
    displayName: safeDisplayName(row.display_name),
    avatarUrl: (row.avatar_url as string | null) ?? undefined,
    bio: (row.bio as string | null) ?? undefined,
    tradingRegion: (row.trading_region as string | null) ?? undefined,
    internationalTradingEnabled: (row.international_trading_enabled as boolean) ?? false,
    // ── Migration 007 fields ─────────────────────────────────────────────
    town: (row.town as string | null) ?? undefined,
    county: (row.county as string | null) ?? undefined,
    openToLocalTrades: (row.open_to_local_trades as boolean) ?? false,
    openToPostalTrades: (row.open_to_postal_trades as boolean) ?? false,
    happyToTravel: (row.happy_to_travel as boolean) ?? false,
    isAdmin: (row.is_admin as boolean) ?? false,
  };
}

function rowToPinSubmission(row: Record<string, unknown>): PinSubmission {
  return {
    id: row.id as string,
    submittedBy: row.submitted_by as string,
    proposedName: (row.proposed_name as string | null) ?? '',
    brand: (row.brand as string | null) ?? '',
    seriesName: (row.series_name as string | null) ?? undefined,
    releaseLocation: (row.release_location as string | null) ?? undefined,
    releaseYear: (row.release_year as number | null) ?? undefined,
    editionType: (row.edition_type as EditionType) ?? 'unknown',
    editionSize: (row.edition_size as number | null) ?? undefined,
    facNumber: (row.fac_number as string | null) ?? undefined,
    sku: (row.sku as string | null) ?? undefined,
    characterNames: (row.character_names as string[] | null) ?? undefined,
    frontImagePath: row.front_image_path as string,
    backImagePath: (row.back_image_path as string | null) ?? undefined,
    notes: (row.notes as string | null) ?? undefined,
    status: row.status as PinSubmissionStatus,
    reviewerNotes: (row.reviewer_notes as string | null) ?? undefined,
    approvedPinId: (row.approved_pin_id as string | null) ?? undefined,
    approvedPinhuntId: (row.approved_pin as { pinhunt_id: string } | null)?.pinhunt_id ?? undefined,
    approvedPinTitle: (row.approved_pin as { title?: string } | null)?.title ?? undefined,
    rightsConfirmedAt: (row.rights_confirmed_at as string | null) ?? undefined,
    aiIdentification: (row.ai_identification as SubmissionAiIdentification | null) ?? undefined,
    originalMetadata: (row.original_metadata as Record<string, unknown> | null) ?? undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function rowToContributedImage(row: Record<string, unknown>): ContributedPinImage {
  const pin = row.pin as { pinhunt_id?: string; title?: string; image_url?: string | null } | null;
  return {
    id: row.id as string,
    pinId: row.pin_id as string,
    pinhuntId: pin?.pinhunt_id ?? undefined,
    pinTitle: pin?.title ?? undefined,
    pinImageUrl: pin?.image_url ?? undefined,
    uploadedBy: row.uploaded_by as string,
    storagePath: row.image_url as string,
    rawStoragePath: (row.raw_storage_path as string | null) ?? undefined,
    status: row.status as ContributedImageStatus,
    contributorConsentAt: row.contributor_consent_at as string,
    proposalReason: (row.proposal_reason as ContributedImageReason | null) ?? undefined,
    reviewerNotes: (row.reviewer_notes as string | null) ?? undefined,
    reviewedBy: (row.reviewed_by as string | null) ?? undefined,
    reviewedAt: (row.reviewed_at as string | null) ?? undefined,
    createdAt: row.created_at as string,
  };
}

function rowToExternalSaleListing(row: Record<string, unknown>): ExternalSaleListing {
  return {
    id: row.id as string,
    sellerId: row.seller_id as string,
    pinId: row.pin_id as string,
    platform: row.platform as ExternalSaleListing['platform'],
    listingUrl: row.listing_url as string,
    askingPrice: (row.asking_price as number | null) ?? undefined,
    currency: (row.currency as string | null) ?? undefined,
    status: row.status as ExternalSaleListing['status'],
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** Maps get_reported_message's jsonb (migration 072). Unknown shapes read as 'gone'. */
export function rowToReportedMessageView(data: unknown): ReportedMessageView {
  const d = (data ?? {}) as Record<string, unknown>;
  const status = d.status === 'ok' || d.status === 'removed' ? d.status : 'gone';
  const m = d.message as Record<string, unknown> | null | undefined;
  if (status === 'gone' || !m) return { status: 'gone' };
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const removal = d.removal as Record<string, unknown> | null | undefined;
  return {
    status,
    message: {
      id: m.id as string,
      senderId: (m.sender_id as string | null) ?? undefined,
      body: conversationMessageBody(m),
      messageType: ((m.message_type as string) ?? 'text') as ConversationMessage['messageType'],
      pinIds: strings(m.pin_ids),
      forTradePinIds: strings(m.for_trade_pin_ids),
      photoUrls: strings(m.photo_urls),
      createdAt: m.created_at as string,
      removedAt: (m.removed_at as string | null) ?? undefined,
    },
    removal: removal
      ? {
          adminId: (removal.admin_id as string | null) ?? undefined,
          reason: (removal.reason as string | null) ?? undefined,
          createdAt: removal.created_at as string,
        }
      : undefined,
  };
}

/** Structured messages retain a readable preview for existing conversation UIs. */
function conversationMessageBody(row: Record<string, unknown>): string {
  const body = (row.body as string | null) ?? '';
  if (body.trim()) return body;
  const type = row.message_type as string | null;
  if (type === 'pin_share') {
    const count = Array.isArray(row.pin_ids) ? row.pin_ids.length : 0;
    return count === 1 ? 'Shared a pin' : `Shared ${count || 'some'} pins`;
  }
  if (type === 'photo') {
    const count = Array.isArray(row.photo_urls) ? row.photo_urls.length : 0;
    return count === 1 ? 'Shared a photo' : `Shared ${count || 'some'} photos`;
  }
  return 'Message';
}

function rowToTradeItem(r: Record<string, unknown>): TradeItem {
  return {
    id: r.id as string,
    tradeId: r.trade_id as string,
    userPinId: (r.user_pin_id as string | null) ?? undefined,
    direction: r.direction as TradeItem['direction'],
    pinId: (r.pin_id as string | null) ?? undefined,
    pinhuntId: (r.pinhunt_id as string | null) ?? undefined,
    title: (r.title as string | null) ?? undefined,
    quantity: typeof r.quantity === 'number' ? r.quantity : 1,
    createdAt: r.created_at as string,
  };
}

function tradeItemsParam(items: TradeItemInput[]) {
  return items.map(i => ({ pinhunt_id: i.pinhuntId, direction: i.direction, quantity: i.quantity ?? 1 }));
}

function rowToTrade(row: Record<string, unknown>): Trade {
  return {
    id: row.id as string,
    initiatorId: (row.initiator_id as string | null) ?? '',
    recipientId: (row.recipient_id as string | null) ?? '',
    ...(row.counterparty_deleted_at ? { counterpartyDeleted: true } : {}),
    status: row.status as Trade['status'],
    notes: (row.notes as string | null) ?? undefined,
    initiatorPostedAt: (row.initiator_posted_at as string | null) ?? undefined,
    recipientPostedAt: (row.recipient_posted_at as string | null) ?? undefined,
    initiatorCarrier: (row.initiator_carrier as string | null) ?? undefined,
    recipientCarrier: (row.recipient_carrier as string | null) ?? undefined,
    initiatorTracking: (row.initiator_tracking as string | null) ?? undefined,
    recipientTracking: (row.recipient_tracking as string | null) ?? undefined,
    initiatorReceivedAt: (row.initiator_received_at as string | null) ?? undefined,
    recipientReceivedAt: (row.recipient_received_at as string | null) ?? undefined,
    problemReportedBy: (row.problem_reported_by as string | null) ?? undefined,
    problemReportedAt: (row.problem_reported_at as string | null) ?? undefined,
    problemReason: (row.problem_reason as string | null) ?? undefined,
    problemResolutionNote: (row.problem_resolution_note as string | null) ?? undefined,
    itemsVersion: typeof row.items_version === 'number' ? row.items_version : undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

// ─── Profile column lists ─────────────────────────────────────────────────────
// Signed-in clients read profiles from a column list (migration 062), so
// select('*') fails and every read must use an explicit list. Postcode and
// coordinates are not on it. A collector's own postcode comes from
// get_my_postcode().
//
// BASE_PROFILE_COLUMNS: columns present in the initial schema (migrations 001–006).
//   Used as a fallback when migration 007/008 haven't been applied yet.
//
// SAFE_PROFILE_COLUMNS: full list including discovery fields added in 007/008.
//   Preferred when migrations are applied.

const BASE_PROFILE_COLUMNS = [
  'id', 'username', 'display_name', 'avatar_url', 'bio', 'location',
  'trading_region', 'international_trading_enabled', 'allow_trade_requests',
  'allow_messages', 'profile_visibility', 'is_admin', 'created_at', 'updated_at',
].join(', ');

const SAFE_PROFILE_COLUMNS = [
  ...BASE_PROFILE_COLUMNS.split(', '),
  // migration 007 — local discovery fields (coordinates excluded)
  'town', 'county', 'country',
  'has_location_set',           // safe boolean — kept in sync by trigger (migration 008)
  'nearby_discovery_enabled', 'preferred_radius_miles',
  'open_to_local_trades', 'open_to_postal_trades', 'happy_to_travel',
].join(', ');

/**
 * Returns true when the Supabase error indicates a column doesn't exist yet
 * (i.e. migration 007/008 haven't been applied to this environment).
 * PostgreSQL error code 42703 = undefined_column.
 */
/** SAFE_PROFILE_COLUMNS plus home_market (migration 068), tried first. */
const MARKET_PROFILE_COLUMNS = `${SAFE_PROFILE_COLUMNS}, home_market`;

/** True when the missing column is home_market, i.e. migration 068 isn't applied yet. */
function isMissingHomeMarket(err: { code?: string; message?: string } | null): boolean {
  return isMissingColumnError(err) && Boolean(err?.message?.includes('home_market'));
}

/** get_for_trade_inventory takes at most 1000 pin ids per call (migration 117). */
const FOR_TRADE_ID_BATCH = 500;

type WallRow = { id: string; image_path: string; caption: string | null; created_at: string };

function rowToWallPhoto(r: WallRow): WallPhoto {
  return {
    id: r.id,
    imagePath: r.image_path,
    caption: r.caption ?? undefined,
    createdAt: r.created_at,
  };
}

type WallSocialRow = { like_count: number; comment_count: number; liked_by_me: boolean };

function rowToWallSocial(r: WallSocialRow): WallPhotoSocial {
  return { likeCount: Number(r.like_count), commentCount: Number(r.comment_count), likedByMe: r.liked_by_me === true };
}

type WallCommentRow = {
  id: string; author_id: string; author_username: string | null; author_avatar_url: string | null;
  body: string; created_at: string;
};

function rowToWallComment(r: WallCommentRow): WallPhotoComment {
  return {
    id: r.id,
    authorId: r.author_id,
    authorUsername: r.author_username ?? undefined,
    authorAvatarUrl: r.author_avatar_url ?? undefined,
    body: r.body,
    createdAt: r.created_at,
  };
}

/** Wall pages are 1–60 photos (the RPC applies the same clamp). */
function clampWallLimit(limit?: number): number {
  return Math.min(Math.max(Math.floor(limit ?? 60), 1), 60);
}

function isMissingFunctionError(err: { code?: string; message?: string }): boolean {
  return err.code === 'PGRST202' || err.code === '42883' || /could not find the function/i.test(err.message ?? '');
}

function isMissingColumnError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    Boolean(err.message?.includes('does not exist') && err.message?.includes('column'))
  );
}

// ─── SELECT fragment for user_pins with joined pin data ───────────────────────

const SELECT_USER_PINS = `
  *,
  pins(
    *,
    pin_characters(characters(name)),
    pin_categories(categories(name))
  )
`.trim();

// ─── Implementation ───────────────────────────────────────────────────────────

class SupabaseUserPinRepository implements IUserPinRepository {
  constructor(private readonly client: SupabaseClient<Database>) {}

  // ── Profile ───────────────────────────────────────────────────────────

  async getProfile(userId: string): Promise<Profile | null> {
    let { data, error } = await this.client
      .from('profiles')
      .select(MARKET_PROFILE_COLUMNS)
      .eq('id', userId)
      .maybeSingle();

    // Migration 068 not yet applied: the same columns without home_market.
    if (isMissingHomeMarket(error as { code?: string; message?: string })) {
      ({ data, error } = await this.client
        .from('profiles')
        .select(SAFE_PROFILE_COLUMNS)
        .eq('id', userId)
        .maybeSingle());
    }

    // Migrations 007/008 not yet applied — fall back to base columns.
    if (isMissingColumnError(error as { code?: string; message?: string })) {
      ({ data, error } = await this.client
        .from('profiles')
        .select(BASE_PROFILE_COLUMNS)
        .eq('id', userId)
        .maybeSingle());
    }

    if (error) throw new Error(error.message);
    if (!data) return null;
    return rowToProfile(data as unknown as Record<string, unknown>);
  }

  async getMyProfile(userId: string): Promise<Profile | null> {
    const profile = await this.getProfile(userId);
    return profile ? this.withMyPostcode(profile) : null;
  }

  /** Adds the signed-in collector's postcode. The profile is still usable without it. */
  private async withMyPostcode(profile: Profile): Promise<Profile> {
    const { data, error } = await (this.client as any).rpc('get_my_postcode');
    if (error || typeof data !== 'string') return profile;
    return { ...profile, postcode: data };
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<Profile> {
    // Use upsert so this works even if the trigger hasn't created the row yet
    // (handles accounts created before migration 003 was applied).
    const upsertData: Record<string, unknown> = { id: userId, updated_at: new Date().toISOString() };
    if (input.username !== undefined) upsertData.username = input.username ?? null;
    if (input.displayName !== undefined) upsertData.display_name = input.displayName ?? null;
    if (input.avatarUrl !== undefined) upsertData.avatar_url = input.avatarUrl ?? null;
    if (input.bio !== undefined) upsertData.bio = input.bio ?? null;
    if (input.location !== undefined) upsertData.location = input.location ?? null;
    if (input.tradingRegion !== undefined) upsertData.trading_region = input.tradingRegion ?? null;
    if (input.internationalTradingEnabled !== undefined) upsertData.international_trading_enabled = input.internationalTradingEnabled;
    if (input.allowTradeRequests !== undefined) upsertData.allow_trade_requests = input.allowTradeRequests;
    if (input.allowMessages !== undefined) upsertData.allow_messages = input.allowMessages;
    if (input.profileVisibility !== undefined) upsertData.profile_visibility = input.profileVisibility;
    // ── Migration 007: local discovery ──────────────────────────────────────
    if (input.town !== undefined) upsertData.town = input.town ?? null;
    if (input.county !== undefined) upsertData.county = input.county ?? null;
    if (input.country !== undefined) upsertData.country = input.country ?? null;
    if (input.nearbyDiscoveryEnabled !== undefined) upsertData.nearby_discovery_enabled = input.nearbyDiscoveryEnabled;
    if (input.preferredRadiusMiles !== undefined) upsertData.preferred_radius_miles = input.preferredRadiusMiles;
    if (input.openToLocalTrades !== undefined) upsertData.open_to_local_trades = input.openToLocalTrades;
    if (input.openToPostalTrades !== undefined) upsertData.open_to_postal_trades = input.openToPostalTrades;
    if (input.happyToTravel !== undefined) upsertData.happy_to_travel = input.happyToTravel;
    if (input.homeMarket !== undefined) upsertData.home_market = input.homeMarket;

    let { data, error } = await this.client
      .from('profiles')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .upsert(upsertData as any, { onConflict: 'id' })
      .select(MARKET_PROFILE_COLUMNS)
      .single();

    // Migration 068 not yet applied.
    if (isMissingHomeMarket(error as { code?: string; message?: string })) {
      if (input.homeMarket !== undefined) {
        throw new PinRepositoryError('NOT_FOUND', 'Choosing a home market isn\u2019t available yet.', error);
      }
      ({ data, error } = await this.client
        .from('profiles')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .upsert(upsertData as any, { onConflict: 'id' })
        .select(SAFE_PROFILE_COLUMNS)
        .single());
    }

    // Migrations 007/008 not yet applied — retry returning base columns only.
    if (isMissingColumnError(error as { code?: string; message?: string })) {
      const fallback = await this.client
        .from('profiles')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .upsert(upsertData as any, { onConflict: 'id' })
        .select(BASE_PROFILE_COLUMNS)
        .single();
      if (fallback.error) throw new Error(fallback.error.message);
      return rowToProfile(fallback.data as unknown as Record<string, unknown>);
    }

    if (error) throw new Error(error.message);
    return this.withMyPostcode(rowToProfile(data as unknown as Record<string, unknown>));
  }

  async updateMyProfile(userId: string, input: UpdateProfileInput): Promise<Profile> {
    return this.updateProfile(userId, input);
  }

  // ── Public list pages (migration 103, #147) ───────────────────────────────

  /**
   * The signed-in collector's own opt-ins, through get_my_list_sharing
   * (migration 104): only the owner can read them. userId is kept for the
   * interface; the function uses the session's user.
   */
  async getListSharing(_userId: string): Promise<ListSharing | null> {
    const { data, error } = await (this.client as any).rpc('get_my_list_sharing');
    // Migrations 103/104 not applied yet: the setting isn't offered.
    if (error && isMissingFunctionError(error)) return null;
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined;
    if (!row) return null;
    return { iso: row.share_iso_list === true, trade: row.share_trade_list === true };
  }

  async setListSharing(userId: string, sharing: Partial<ListSharing>): Promise<void> {
    if (sharing.iso === undefined && sharing.trade === undefined) return;
    const { error } = await this.client
      .from('profiles')
      .update({
        ...(sharing.iso !== undefined ? { share_iso_list: sharing.iso } : {}),
        ...(sharing.trade !== undefined ? { share_trade_list: sharing.trade } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);
    if (error) throw new Error(error.message);
  }

  async getPublicProfile(username: string): Promise<PublicProfile | null> {
    // Use the `profiles` table directly with explicit safe column selection so
    // that new migration-007 fields are available without waiting for the
    // public_profiles view to be updated. approx_lat/approx_lng are never
    // included in the select list — only display-safe fields are fetched.
    const { data, error } = await this.client
      .from('profiles')
      .select('id, username, display_name, avatar_url, bio, trading_region, international_trading_enabled, town, county, open_to_local_trades, open_to_postal_trades, happy_to_travel')
      .eq('username', username.toLowerCase())
      .eq('profile_visibility', 'public')
      .not('username', 'is', null)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return null;
    return rowToPublicProfile(data as unknown as Record<string, unknown>);
  }

  async searchCollectors(input: SearchCollectorsInput): Promise<PublicProfile[]> {
    let query = this.client
      .from('profiles')
      .select('id, username, display_name, avatar_url, bio, trading_region, international_trading_enabled, town, county, open_to_local_trades, open_to_postal_trades, happy_to_travel')
      .eq('profile_visibility', 'public')
      .not('username', 'is', null);

    if (input.query?.trim()) {
      const term = `%${input.query.trim().toLowerCase()}%`;
      query = query.or(`username.ilike.${term},display_name.ilike.${term}`);
    }

    if (input.tradingRegion?.trim()) {
      query = query.ilike('trading_region', `%${input.tradingRegion.trim()}%`);
    }

    query = query
      .order('username', { ascending: true })
      .limit(input.limit ?? 30)
      .range(input.offset ?? 0, (input.offset ?? 0) + (input.limit ?? 30) - 1);

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(rowToPublicProfile);
  }

  async checkUsernameAvailable(username: string, excludeUserId?: string): Promise<boolean> {
    let query = this.client
      .from('profiles')
      .select('id')
      .eq('username', username.toLowerCase());

    if (excludeUserId) {
      query = query.neq('id', excludeUserId);
    }

    const { data, error } = await query.maybeSingle();
    if (error) throw new Error(error.message);
    return data === null; // null means no matching row → username is available
  }

  // ── Collection ────────────────────────────────────────────────────────

  async getUserCollection(userId: string): Promise<UserPin[]> {
    const { data, error } = await this.client
      .from('user_pins')
      .select(SELECT_USER_PINS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(rowToUserPin);
  }

  async addPinToCollection(userId: string, input: AddUserPinInput): Promise<UserPin> {
    // Resolve pinhunt_id → DB UUID (the app always passes pinhunt_id as pinId)
    const { data: pinRow, error: pinErr } = await this.client
      .from('pins')
      .select('id')
      .eq('pinhunt_id', input.pinId)
      .maybeSingle();

    if (pinErr) throw new Error(pinErr.message);
    if (!pinRow) throw new Error(`Pin not found in catalogue: ${input.pinId}`);

    const { data, error } = await this.client
      .from('user_pins')
      .insert({
        user_id: userId,
        pin_id: (pinRow as { id: string }).id,
        status: input.status,
        quantity: input.quantity ?? 1,
        acquired_date: input.acquiredDate ?? null,
        purchase_price_gbp: input.purchasePriceGBP ?? null,
        notes: input.notes ?? null,
        condition: input.condition ?? null,
        is_favourite: input.isFavourite ?? false,
      })
      .select(SELECT_USER_PINS)
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new Error(`Pin ${input.pinId} is already in your collection`);
      }
      throw new Error(error.message);
    }

    return rowToUserPin(data as unknown as Record<string, unknown>);
  }

  async updateUserPin(userPinId: string, input: UpdateUserPinInput): Promise<UserPin> {
    const updates: Record<string, unknown> = {};
    if (input.status !== undefined) updates.status = input.status;
    if (input.quantity !== undefined) updates.quantity = input.quantity;
    if (input.acquiredDate !== undefined) updates.acquired_date = input.acquiredDate;
    if (input.purchasePriceGBP !== undefined) updates.purchase_price_gbp = input.purchasePriceGBP;
    if (input.currentValueGBP !== undefined) updates.current_value_gbp = input.currentValueGBP;
    if (input.notes !== undefined) updates.notes = input.notes;
    if (input.condition !== undefined) updates.condition = input.condition;
    if (input.isFavourite !== undefined) updates.is_favourite = input.isFavourite;

    const { data, error } = await this.client
      .from('user_pins')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update(updates as any)
      .eq('id', userPinId)
      .select(SELECT_USER_PINS)
      .single();

    if (error) throw new Error(error.message);
    return rowToUserPin(data as unknown as Record<string, unknown>);
  }

  async removeUserPin(userPinId: string): Promise<void> {
    const { error } = await this.client
      .from('user_pins')
      .delete()
      .eq('id', userPinId);

    if (error) throw new Error(error.message);
  }

  async getTrackedSetIds(userId: string): Promise<string[]> {
    const { data, error } = await this.client
      .from('user_tracked_sets')
      .select('set_id')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as Array<{ set_id: string }>).map(row => row.set_id);
  }

  async trackSet(userId: string, setId: string): Promise<void> {
    const { error } = await this.client
      .from('user_tracked_sets')
      .upsert({ user_id: userId, set_id: setId }, { onConflict: 'user_id,set_id' });

    if (error) throw new Error(error.message);
  }

  async untrackSet(userId: string, setId: string): Promise<void> {
    const { error } = await this.client
      .from('user_tracked_sets')
      .delete()
      .eq('user_id', userId)
      .eq('set_id', setId);

    if (error) throw new Error(error.message);
  }

  // ── Trades ────────────────────────────────────────────────────────────

  async getUserTrades(userId: string): Promise<Trade[]> {
    // Open trades are fetched on their own, so a long history can't push one
    // out of the list. Accepted and problem trades hold account deletion.
    const mine = () => this.client
      .from('trades')
      .select('*')
      .or(`initiator_id.eq.${userId},recipient_id.eq.${userId}`);
    const [open, past] = await Promise.all([
      // `problem` (migration 057) isn't in the generated types yet.
      mine().in('status', ['pending', 'accepted', 'problem'] as never[]).order('updated_at', { ascending: false }),
      mine().in('status', ['completed', 'rejected', 'cancelled'] as never[]).order('updated_at', { ascending: false }).limit(200),
    ]);

    if (open.error) throw new Error(open.error.message);
    if (past.error) throw new Error(past.error.message);
    const trades = ([...(open.data ?? []), ...(past.data ?? [])] as Record<string, unknown>[]).map(rowToTrade);
    // A deleted collector's id is '' (migration 128): nothing to look up.
    const otherIds = [...new Set(trades.map(t => (t.initiatorId === userId ? t.recipientId : t.initiatorId)))].filter(Boolean);
    if (otherIds.length === 0) return trades;

    // Names are a nicety: a list without them still gets a collector to the trade.
    const { data: names } = await this.client.from('profiles').select('id, username').in('id', otherIds);
    const usernames = new Map(
      ((names ?? []) as { id: string; username: string | null }[]).map(n => [n.id, n.username ?? undefined]),
    );
    return trades.map(t => ({
      ...t,
      otherUsername: usernames.get(t.initiatorId === userId ? t.recipientId : t.initiatorId),
    }));
  }

  async getProfileUsername(userId: string): Promise<string | null> {
    // Same profiles select getUserTrades makes. A name is a nicety: no throw.
    const { data } = await this.client.from('profiles').select('username').eq('id', userId).maybeSingle();
    return (data as { username: string | null } | null)?.username ?? null;
  }

  async getTrade(tradeId: string): Promise<Trade | null> {
    const { data, error } = await this.client
      .from('trades')
      .select('*, trade_items(*), trade_messages(*)')
      .eq('id', tradeId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return null;

    const row = data as Record<string, unknown>;
    const trade = rowToTrade(row);
    trade.items = ((row.trade_items as Record<string, unknown>[]) ?? []).map(rowToTradeItem);
    trade.messages = ((row.trade_messages as Record<string, unknown>[]) ?? []).map(r => ({
      id: r.id as string,
      tradeId: r.trade_id as string,
      senderId: r.sender_id as string,
      message: r.message as string,
      createdAt: r.created_at as string,
    }));
    return trade;
  }

  // Trades change only through the migration 057 functions, which enforce who
  // may do what. Their messages are written for collectors, so pass them on.
  private async callTradeRpc(fn: string, args: Record<string, unknown>): Promise<Trade> {
    const { data, error } = await (this.client as any).rpc(fn, args);
    if (error) throw new Error(error.message);
    return rowToTrade(data as Record<string, unknown>);
  }

  proposeTrade(recipientId: string, notes?: string): Promise<Trade> {
    return this.callTradeRpc('trade_propose', { p_recipient_id: recipientId, p_notes: notes ?? null });
  }

  proposeTradeInChat(conversationId: string, items: TradeItemInput[], notes?: string): Promise<Trade> {
    return this.callTradeRpc('trade_propose_in_chat', {
      p_conversation_id: conversationId,
      p_notes: notes ?? null,
      p_items: tradeItemsParam(items),
    });
  }

  setTradeItems(tradeId: string, items: TradeItemInput[]): Promise<Trade> {
    return this.callTradeRpc('trade_set_items', { p_trade_id: tradeId, p_items: tradeItemsParam(items) });
  }

  async getTradesWaitingCount(): Promise<number> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('trades_waiting_for_me');
    if (error) throw new Error(error.message);
    return typeof data === 'number' ? data : Number(data ?? 0) || 0;
  }

  async getConversationIdForTrade(tradeId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('conversations')
      .select('id')
      .eq('trade_id', tradeId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return ((data as { id?: string } | null)?.id) ?? null;
  }

  async getTradeItems(tradeIds: string[]): Promise<Record<string, TradeItem[]>> {
    const out: Record<string, TradeItem[]> = {};
    if (tradeIds.length === 0) return out;
    const { data, error } = await this.client
      .from('trade_items')
      .select('*')
      .in('trade_id', tradeIds)
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const item = rowToTradeItem(row);
      (out[item.tradeId] ??= []).push(item);
    }
    return out;
  }

  async getContactPreferences(userId: string): Promise<ContactPreferences> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('collector_contact_preferences', { p_user: userId });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as
      | { accepts_messages?: boolean; accepts_trade_requests?: boolean }
      | null;
    return {
      acceptsMessages: row?.accepts_messages === true,
      acceptsTradeRequests: row?.accepts_trade_requests === true,
    };
  }

  acceptTrade(tradeId: string, itemsVersion?: number): Promise<Trade> {
    return this.callTradeRpc('trade_accept', {
      p_trade_id: tradeId,
      ...(itemsVersion === undefined ? {} : { p_items_version: itemsVersion }),
    });
  }

  declineTrade(tradeId: string): Promise<Trade> {
    return this.callTradeRpc('trade_decline', { p_trade_id: tradeId });
  }

  cancelTrade(tradeId: string): Promise<Trade> {
    return this.callTradeRpc('trade_cancel', { p_trade_id: tradeId });
  }

  markTradePosted(tradeId: string, input: MarkTradePostedInput = {}): Promise<Trade> {
    return this.callTradeRpc('trade_mark_posted', {
      p_trade_id: tradeId,
      p_carrier: input.carrier ?? null,
      p_tracking: input.tracking ?? null,
    });
  }

  markTradeReceived(tradeId: string): Promise<Trade> {
    return this.callTradeRpc('trade_mark_received', { p_trade_id: tradeId });
  }

  reportTradeProblem(tradeId: string, reason: string): Promise<Trade> {
    return this.callTradeRpc('trade_report_problem', { p_trade_id: tradeId, p_reason: reason });
  }

  async getProblemTrades(): Promise<ProblemTrade[]> {
    const { data, error } = await (this.client as any).rpc('admin_list_problem_trades');
    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(row => ({
      id: row.id as string,
      initiatorId: row.initiator_id as string,
      recipientId: row.recipient_id as string,
      initiatorUsername: (row.initiator_username as string | null) ?? undefined,
      recipientUsername: (row.recipient_username as string | null) ?? undefined,
      initiatorPostedAt: (row.initiator_posted_at as string | null) ?? undefined,
      recipientPostedAt: (row.recipient_posted_at as string | null) ?? undefined,
      initiatorTracking: (row.initiator_tracking as string | null) ?? undefined,
      recipientTracking: (row.recipient_tracking as string | null) ?? undefined,
      initiatorCarrier: (row.initiator_carrier as string | null) ?? undefined,
      recipientCarrier: (row.recipient_carrier as string | null) ?? undefined,
      initiatorReceivedAt: (row.initiator_received_at as string | null) ?? undefined,
      recipientReceivedAt: (row.recipient_received_at as string | null) ?? undefined,
      reportedBy: (row.problem_reported_by as string | null) ?? undefined,
      reportedAt: (row.problem_reported_at as string | null) ?? undefined,
      reason: (row.problem_reason as string | null) ?? undefined,
    }));
  }

  async resolveTradeProblem(tradeId: string, outcome: 'completed' | 'cancelled', note?: string): Promise<void> {
    const { error } = await (this.client as any).rpc('admin_resolve_trade_problem', {
      p_trade_id: tradeId,
      p_outcome: outcome,
      p_note: note ?? null,
    });
    if (error) throw new Error(error.message);
  }

  async sendTradeMessage(
    tradeId: string,
    senderId: string,
    message: string,
  ): Promise<TradeMessage> {
    const { data, error } = await this.client
      .from('trade_messages')
      .insert({ trade_id: tradeId, sender_id: senderId, message })
      .select()
      .single();

    if (error) throw new Error(error.message);
    const row = data as Record<string, unknown>;
    return {
      id: row.id as string,
      tradeId: row.trade_id as string,
      senderId: row.sender_id as string,
      message: row.message as string,
      createdAt: row.created_at as string,
    };
  }

  // ── External marketplace listings ───────────────────────────────────────────

  async createExternalSaleListing(
    sellerId: string,
    input: CreateExternalSaleListingInput,
  ): Promise<ExternalSaleListing> {
    // Resolve pinhunt_id → internal UUID (same pattern as addPinToCollection)
    const { data: pinRow, error: pinError } = await this.client
      .from('pins')
      .select('id')
      .eq('pinhunt_id', input.pinPinhuntId)
      .maybeSingle();
    if (pinError) throw new Error(pinError.message);
    if (!pinRow) throw new Error(`Pin not found: ${input.pinPinhuntId}`);

    const { data, error } = await this.client
      .from('external_sale_listings')
      .insert({
        seller_id: sellerId,
        pin_id: (pinRow as { id: string }).id,
        platform: input.platform,
        listing_url: input.listingUrl,
        asking_price: input.askingPrice ?? null,
        currency: input.currency ?? null,
        status: input.status ?? 'active',
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToExternalSaleListing(data as Record<string, unknown>);
  }

  async updateExternalSaleListing(
    listingId: string,
    input: UpdateExternalSaleListingInput,
  ): Promise<ExternalSaleListing> {
    const updates: Record<string, unknown> = {};
    if (input.listingUrl !== undefined) updates.listing_url = input.listingUrl;
    if (input.askingPrice !== undefined) updates.asking_price = input.askingPrice ?? null;
    if (input.currency !== undefined) updates.currency = input.currency ?? null;
    if (input.status !== undefined) updates.status = input.status;

    const { data, error } = await this.client
      .from('external_sale_listings')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update(updates as any)
      .eq('id', listingId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToExternalSaleListing(data as Record<string, unknown>);
  }

  async removeExternalSaleListing(listingId: string): Promise<void> {
    const { error } = await this.client
      .from('external_sale_listings')
      .delete()
      .eq('id', listingId);
    if (error) throw new Error(error.message);
  }

  async getExternalListingsForPin(pinPinhuntId: string): Promise<ExternalSaleListing[]> {
    // Resolve pinhunt_id → internal UUID
    const { data: pinRow, error: pinError } = await this.client
      .from('pins')
      .select('id')
      .eq('pinhunt_id', pinPinhuntId)
      .maybeSingle();
    if (pinError) throw new Error(pinError.message);
    if (!pinRow) return []; // unknown pin → no listings

    const pinUuid = (pinRow as { id: string }).id;
    const { data, error } = await this.client
      .from('external_sale_listings')
      .select('*, profiles(username, display_name)')
      .eq('pin_id', pinUuid)
      .eq('status', 'active')
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(row => {
      const profileRow = row.profiles as Record<string, unknown> | null;
      return {
        ...rowToExternalSaleListing(row),
        sellerUsername: (profileRow?.username as string | null) ?? undefined,
        sellerDisplayName: safeDisplayName(profileRow?.display_name),
      };
    });
  }

  async getSellerExternalListings(sellerId: string): Promise<ExternalSaleListing[]> {
    const { data, error } = await this.client
      .from('external_sale_listings')
      .select('*, pins(pinhunt_id, title, image_url)')
      .eq('seller_id', sellerId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(row => {
      const pinRow = row.pins as Record<string, unknown> | null;
      return {
        ...rowToExternalSaleListing(row),
        pinTitle: (pinRow?.title as string | null) ?? undefined,
        pinPinhuntId: (pinRow?.pinhunt_id as string | null) ?? undefined,
        pinImageUrl: (pinRow?.image_url as string | null) ?? undefined,
      };
    });
  }

  async markExternalListingSold(listingId: string): Promise<ExternalSaleListing> {
    return this.updateExternalSaleListing(listingId, { status: 'sold' });
  }

  // ── Pin submissions ───────────────────────────────────────────────────────────

  /**
   * Upload a base64-encoded image to Supabase Storage and return the storage
   * path. Takes base64 (as returned directly by the image picker/manipulator)
   * rather than fetching a local file URI — `fetch(uri).blob()` is unreliable
   * on-device in React Native.
   */
  private async uploadSubmissionImage(
    userId: string,
    submissionId: string,
    base64: string,
    side: 'front' | 'back',
  ): Promise<string> {
    const path = `${userId}/${submissionId}/${side}.jpg`;
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const { error } = await this.client.storage
      .from('pin-submissions')
      .upload(path, bytes, { contentType: 'image/jpeg', upsert: true });
    if (error) throw new Error(`Image upload failed: ${error.message}`);
    return path;
  }

  async createPinSubmission(userId: string, input: CreatePinSubmissionInput): Promise<PinSubmission> {
    const submissionId = generateSubmissionId();

    // Upload front image (required).
    const frontPath = await this.uploadSubmissionImage(userId, submissionId, input.frontImageBase64, 'front');

    // Upload back image (optional).
    let backPath: string | null = null;
    if (input.backImageBase64) {
      backPath = await this.uploadSubmissionImage(userId, submissionId, input.backImageBase64, 'back');
    }

    return this.createPinSubmissionFromPaths(userId, input, submissionId, frontPath, backPath);
  }

  async createPinSubmissionFromPaths(
    userId: string,
    input: PinSubmissionMetadataInput,
    submissionId: string,
    frontImagePath: string,
    backImagePath: string | null,
  ): Promise<PinSubmission> {
    const { data, error } = await this.client
      .from('pin_submissions')
      .insert({
        id: submissionId,
        submitted_by: userId,
        proposed_name: input.proposedName || null,
        brand: input.brand || null,
        series_name: input.seriesName ?? null,
        release_location: input.releaseLocation ?? null,
        release_year: input.releaseYear ?? null,
        edition_type: (input.editionType ?? 'unknown') as EditionType,
        edition_size: input.editionSize ?? null,
        fac_number: input.facNumber ?? null,
        sku: input.sku ?? null,
        character_names: input.characterNames ?? null,
        front_image_path: frontImagePath,
        back_image_path: backImagePath,
        notes: input.notes ?? null,
        status: (input.status ?? 'draft') as PinSubmissionStatus,
        // Columns from migration 047, sent only when used so a database
        // without 047 still accepts ordinary named submissions.
        ...(input.rightsConfirmed ? { rights_confirmed_at: new Date().toISOString() } : {}),
        ...(input.aiIdentification ? { ai_identification: input.aiIdentification as unknown as Json } : {}),
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async updatePinSubmission(submissionId: string, input: UpdatePinSubmissionInput): Promise<PinSubmission> {
    const updates: Record<string, unknown> = {};
    if (input.proposedName !== undefined) updates.proposed_name = input.proposedName;
    if (input.brand !== undefined) updates.brand = input.brand;
    if (input.seriesName !== undefined) updates.series_name = input.seriesName;
    if (input.releaseLocation !== undefined) updates.release_location = input.releaseLocation;
    if (input.releaseYear !== undefined) updates.release_year = input.releaseYear;
    if (input.editionType !== undefined) updates.edition_type = input.editionType;
    if (input.editionSize !== undefined) updates.edition_size = input.editionSize;
    if (input.facNumber !== undefined) updates.fac_number = input.facNumber;
    if (input.sku !== undefined) updates.sku = input.sku;
    if (input.characterNames !== undefined) updates.character_names = input.characterNames;
    if (input.notes !== undefined) updates.notes = input.notes;

    const { data, error } = await this.client
      .from('pin_submissions')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update(updates as any)
      .eq('id', submissionId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async uploadSubmissionFrontImage(submissionId: string, base64: string): Promise<PinSubmission> {
    const { data: sub, error: subError } = await this.client
      .from('pin_submissions')
      .select('submitted_by')
      .eq('id', submissionId)
      .single();
    if (subError || !sub) throw new Error('Submission not found.');

    const userId = (sub as { submitted_by: string }).submitted_by;
    const frontPath = await this.uploadSubmissionImage(userId, submissionId, base64, 'front');

    const { data, error } = await this.client
      .from('pin_submissions')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update({ front_image_path: frontPath } as any)
      .eq('id', submissionId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async uploadSubmissionBackImage(submissionId: string, base64: string): Promise<PinSubmission> {
    const { data: sub, error: subError } = await this.client
      .from('pin_submissions')
      .select('submitted_by')
      .eq('id', submissionId)
      .single();
    if (subError || !sub) throw new Error('Submission not found.');

    const userId = (sub as { submitted_by: string }).submitted_by;
    const backPath = await this.uploadSubmissionImage(userId, submissionId, base64, 'back');

    const { data, error } = await this.client
      .from('pin_submissions')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update({ back_image_path: backPath } as any)
      .eq('id', submissionId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async submitPinForReview(submissionId: string): Promise<PinSubmission> {
    const { data, error } = await this.client
      .from('pin_submissions')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update({ status: 'submitted' } as any)
      .eq('id', submissionId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async getMyPinSubmissions(userId: string): Promise<PinSubmission[]> {
    const { data, error } = await this.client
      .from('pin_submissions')
      .select('*, approved_pin:pins!approved_pin_id(pinhunt_id, title)')
      .eq('submitted_by', userId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(rowToPinSubmission);
  }

  async getPinSubmission(submissionId: string): Promise<PinSubmission | null> {
    const { data, error } = await this.client
      .from('pin_submissions')
      .select('*, approved_pin:pins!approved_pin_id(pinhunt_id, title)')
      .eq('id', submissionId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return null;
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async deleteDraftSubmission(submissionId: string): Promise<void> {
    // Fetch the submission to get storage paths before deleting.
    const { data: sub, error: fetchError } = await this.client
      .from('pin_submissions')
      .select('submitted_by, front_image_path, back_image_path, status')
      .eq('id', submissionId)
      .maybeSingle();

    if (fetchError) throw new Error(fetchError.message);
    if (!sub) throw new Error('Submission not found.');
    const s = sub as { submitted_by: string; front_image_path: string; back_image_path: string | null; status: string };
    if (s.status !== 'draft') throw new Error('Only draft submissions can be deleted.');

    // Delete the DB row first (RLS enforces ownership + draft status).
    const { error: deleteError } = await this.client
      .from('pin_submissions')
      .delete()
      .eq('id', submissionId);
    if (deleteError) throw new Error(deleteError.message);

    // Clean up storage (best-effort — do not throw on failure).
    const paths: string[] = [s.front_image_path];
    if (s.back_image_path) paths.push(s.back_image_path);
    await this.client.storage.from('pin-submissions').remove(paths).catch(() => {});
  }

  async getSubmissionImageUrl(storagePath: string): Promise<string> {
    const { data, error } = await this.client.storage
      .from('pin-submissions')
      .createSignedUrl(storagePath, 3600);
    if (error || !data?.signedUrl) throw new Error(`Could not generate image URL: ${error?.message ?? 'unknown'}`);
    return data.signedUrl;
  }

  // ── Admin-only submission operations ─────────────────────────────────────────

  async getAllPinSubmissions(input?: GetAllSubmissionsInput): Promise<PinSubmission[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q = (this.client as any)
      .from('pin_submissions')
      .select('*')
      .order('created_at', { ascending: false });

    if (input?.statuses && input.statuses.length > 0) {
      q = q.in('status', input.statuses);
    }
    if (input?.limit !== undefined) {
      const from = input.offset ?? 0;
      q = q.range(from, from + input.limit - 1);
    }

    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(rowToPinSubmission);
  }

  async reviewPinSubmission(submissionId: string, input: AdminReviewInput): Promise<PinSubmission> {
    const updates: Record<string, unknown> = { status: input.status };
    if (input.reviewerNotes !== undefined) {
      updates.reviewer_notes = input.reviewerNotes;
    }

    // Resolve pinhunt_id → internal UUID so we can write the FK column.
    if (input.approvedPinhuntId) {
      const { data: pinRow, error: pinErr } = await this.client
        .from('pins')
        .select('id')
        .eq('pinhunt_id', input.approvedPinhuntId)
        .maybeSingle();
      if (pinErr) throw new Error(pinErr.message);
      if (pinRow) {
        updates.approved_pin_id = (pinRow as { id: string }).id;
      }
    }

    const { data, error } = await this.client
      .from('pin_submissions')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update(updates as any)
      .eq('id', submissionId)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return rowToPinSubmission(data as Record<string, unknown>);
  }

  async findSubmissionDuplicateCandidates(submissionId: string): Promise<DuplicateCandidateResult> {
    const sub = await this.getPinSubmission(submissionId);
    if (!sub) throw new Error('Submission not found');

    const PIN_COLS = 'pinhunt_id, title, brand, collection, release_year, image_url, all_characters';
    // Signal strength — lower ranks first in the result.
    const STRENGTH: Record<string, number> = {
      'FAC number': 0, SKU: 0, 'name + brand': 1, name: 2, 'same set + character': 3, 'AI match': 4,
    };
    const candidates = new Map<string, DuplicateCandidate & { strength: number }>();
    const failedChecks: string[] = [];

    // `label` overrides the shown reason (e.g. "AI match (86%)"); `reason` ranks it.
    const addCandidate = (row: Record<string, unknown>, reason: string, label?: string) => {
      const id = row.pinhunt_id as string;
      const existing = candidates.get(id);
      if (existing) {
        // Several signals agreeing is worth showing.
        if (!existing.matchReason.includes(reason)) existing.matchReason += ` + ${label ?? reason}`;
        existing.strength = Math.min(existing.strength, STRENGTH[reason]);
        return;
      }
      candidates.set(id, {
        pinhuntId: id,
        title: row.title as string,
        brand: row.brand as string,
        collection: row.collection as string,
        releaseYear: (row.release_year as number | null) ?? undefined,
        imageUrl: (row.image_url as string | null) ?? undefined,
        matchReason: label ?? reason,
        strength: STRENGTH[reason],
      });
    };

    // Retired/archived pins aren't merge targets — same filter as searchPins.
    const livePins = () => this.client
      .from('pins')
      .select(PIN_COLS)
      .is('archived_at', null)
      .or('catalogue_status.is.null,catalogue_status.neq.archived');

    // Runs one check, recording (not swallowing) a failure.
    const run = async (label: string, query: PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
      const { data, error } = await query;
      if (error) {
        if (!failedChecks.includes(label)) failedChecks.push(label);
        return [] as Record<string, unknown>[];
      }
      return (data ?? []) as Record<string, unknown>[];
    };

    const norm = (v: string | undefined) => (v ?? '').trim().toLowerCase();
    const checks: Promise<void>[] = [];

    // 1. Identifiers — strongest signal. Catalogue imports have used several
    //    key names for SKUs, so check each.
    const idChecks: Array<[string, string | undefined, string[]]> = [
      ['FAC number', sub.facNumber, ['facNumber', 'fac']],
      ['SKU', sub.sku, ['sku', 'disneySku', 'boxlunchSku', 'loungeflySku']],
    ];
    for (const [label, value, keys] of idChecks) {
      const v = value?.trim();
      if (!v) continue;
      for (const key of keys) {
        checks.push(run(label, livePins().contains('external_identifiers', { [key]: v }).limit(5))
          .then(rows => rows.forEach(r => addCandidate(r, label))));
      }
    }

    // 2. Name — every significant word of the proposed name appears in the
    //    title, in any order. Brand is a bonus, not a requirement, because
    //    submitters and the catalogue spell brands differently
    //    ("Disney" vs "Disney Parks").
    const STOP = new Set(['the', 'and', 'pin', 'pins', 'disney', 'with', 'for', 'of']);
    const tokens = (sub.proposedName ?? '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(t => t.length >= 3 && !STOP.has(t))
      .slice(0, 5);
    if (tokens.length > 0) {
      let q = livePins();
      for (const t of tokens) q = q.ilike('title', `%${t}%`);
      const brand = norm(sub.brand);
      checks.push(run('name', q.limit(15)).then(rows => rows.forEach(r => {
        const pinBrand = norm(r.brand as string);
        const brandMatch = !!brand && !!pinBrand && (pinBrand.includes(brand) || brand.includes(pinBrand));
        addCandidate(r, brandMatch ? 'name + brand' : 'name');
      })));
    }

    // 3. Same set and year with a shared character — catches a pin whose
    //    catalogue title is worded differently from the submission.
    const series = sub.seriesName?.trim().replace(/[,()]/g, ' ');
    const characters = (sub.characterNames ?? []).map(norm).filter(Boolean);
    if (series && sub.releaseYear && characters.length > 0) {
      checks.push(run('same set', livePins()
        .or(`collection.ilike.%${series}%,normalised_series.ilike.%${series}%`)
        .eq('release_year', sub.releaseYear)
        .limit(60)).then(rows => rows.forEach(r => {
          const text = `${norm(r.title as string)} ${norm(r.all_characters as string)}`;
          if (characters.some(c => text.includes(c))) addCandidate(r, 'same set + character');
        })));
    }

    // 4. What the AI scan matched when the photo was submitted (#395) — the
    //    only signal an unnamed, photo-only submission has. Ranked last.
    const aiMatches = (sub.aiIdentification?.matches ?? []).filter(m => m.pinId).slice(0, 5);
    if (aiMatches.length > 0) {
      const confidence = new Map(aiMatches.map(m => [m.pinId, m.confidence]));
      checks.push(run('AI match', livePins().in('pinhunt_id', aiMatches.map(m => m.pinId)))
        .then(rows => rows.forEach(r => {
          const pct = Math.round(confidence.get(r.pinhunt_id as string) ?? 0);
          addCandidate(r, 'AI match', `AI match (${pct}%)`);
        })));
    }

    await Promise.all(checks);

    const sorted = Array.from(candidates.values())
      .sort((a, b) => a.strength - b.strength || a.title.localeCompare(b.title))
      .slice(0, 10)
      .map(({ strength: _strength, ...c }) => c);
    return { candidates: sorted, failedChecks };
  }

  // ── Contributed pin images ────────────────────────────────────────────────────

  async createContributedImage(
    userId: string,
    pinId: string,
    input: CreateContributedImageInput,
  ): Promise<ContributedPinImage> {
    if (!input.consentGranted) {
      throw new Error('Rights consent is required to contribute a pin image.');
    }

    // Resolve pinhunt_id → DB UUID (the app always passes pinhunt_id as pinId).
    const { data: pinRow, error: pinErr } = await this.client
      .from('pins')
      .select('id')
      .eq('pinhunt_id', pinId)
      .maybeSingle();
    if (pinErr) throw new Error(pinErr.message);
    if (!pinRow) throw new Error(`Pin not found in catalogue: ${pinId}`);

    const { data, error } = await this.client
      .from('pin_images')
      .insert({
        pin_id: (pinRow as { id: string }).id,
        image_url: input.storagePath,
        image_type: 'front',
        uploaded_by: userId,
        status: 'pending',
        public_display_allowed: false,
        contributor_consent_at: new Date().toISOString(),
        // Only sent when set, so the 038-era scan flow keeps working on a
        // database without migration 039's proposal_reason column.
        ...(input.proposalReason ? { proposal_reason: input.proposalReason } : {}),
        // Only sent when a raw original was kept, which needs migration 080.
        ...(input.rawStoragePath ? { raw_storage_path: input.rawStoragePath } : {}),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any)
      // Same pin join as the other contributed-image reads: publishing needs pinhuntId.
      .select('*, pin:pins!pin_id(pinhunt_id, title, image_url)')
      .single();

    if (error) throw new Error(error.message);
    return rowToContributedImage(data as Record<string, unknown>);
  }

  async getMyContributedImages(userId: string): Promise<ContributedPinImage[]> {
    const { data, error } = await this.client
      .from('pin_images')
      .select('*, pin:pins!pin_id(pinhunt_id, title, image_url)')
      .eq('uploaded_by', userId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(rowToContributedImage);
  }

  async getPendingContributedImages(): Promise<ContributedPinImage[]> {
    const { data, error } = await this.client
      .from('pin_images')
      .select('*, pin:pins!pin_id(pinhunt_id, title, image_url)')
      .eq('status', 'pending')
      // Contributions only — imported/reference rows (e.g. Pin & Pop) have no uploader.
      .not('uploaded_by', 'is', null)
      .order('created_at', { ascending: true });

    if (error) throw new Error(error.message);
    return (data as unknown as Record<string, unknown>[]).map(rowToContributedImage);
  }

  async getContributedImage(imageId: string): Promise<ContributedPinImage | null> {
    const { data, error } = await this.client
      .from('pin_images')
      .select('*, pin:pins!pin_id(pinhunt_id, title, image_url)')
      .eq('id', imageId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return null;
    return rowToContributedImage(data as Record<string, unknown>);
  }

  async markContributedImageReviewed(
    imageId: string,
    reviewedBy: string,
    input: ReviewContributedImageInput,
  ): Promise<ContributedPinImage> {
    const updates: Record<string, unknown> = {
      status: input.action === 'approve' ? 'approved' : 'rejected',
      reviewed_by: reviewedBy,
      reviewed_at: new Date().toISOString(),
    };
    if (input.reviewerNotes !== undefined) updates.reviewer_notes = input.reviewerNotes;

    // Only while still pending (#916): a second review, by another admin or
    // a double tap, changes nothing and says so.
    const { data, error } = await this.client
      .from('pin_images')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update(updates as any)
      .eq('id', imageId)
      .eq('status', 'pending')
      .select('*, pin:pins!pin_id(pinhunt_id, title, image_url)')
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) {
      throw new PinRepositoryError('CONFLICT', 'This photo has already been reviewed.');
    }
    return rowToContributedImage(data as Record<string, unknown>);
  }

  async getPinAndPopReferences(pinIds: string[]): Promise<Record<string, PinAndPopReference>> {
    const out: Record<string, PinAndPopReference> = {};
    if (pinIds.length === 0) return out;

    const [{ data: pinRows, error: pinErr }, { data: imageRows, error: imageErr }] = await Promise.all([
      this.client.from('pins').select('id, external_identifiers').in('id', pinIds),
      this.client
        .from('pin_images')
        .select('pin_id, image_url, source_record_id, created_at')
        .eq('source', 'pin_and_pop')
        .in('pin_id', pinIds)
        .order('created_at', { ascending: false }),
    ]);
    if (pinErr) throw new Error(pinErr.message);
    // Tolerate a database without migration 037's pin_images.source column.
    if (imageErr && !/source/.test(imageErr.message)) throw new Error(imageErr.message);

    for (const row of (pinRows ?? []) as Array<{ id: string; external_identifiers: ExternalIdentifiers | null }>) {
      const externalId = (row.external_identifiers as Record<string, unknown> | null)?.pin_and_pop;
      if (externalId) {
        out[row.id] = {
          externalId: String(externalId),
          pageUrl: `https://pinandpop.com/pins/${encodeURIComponent(String(externalId))}`,
        };
      }
    }
    for (const row of (imageRows ?? []) as Array<{ pin_id: string; image_url: string; source_record_id: string | null }>) {
      const ref = out[row.pin_id] ?? {};
      if (ref.imageUrl) continue; // newest first — keep the latest
      ref.imageUrl = row.image_url;
      if (!ref.externalId && row.source_record_id) {
        ref.externalId = row.source_record_id;
        ref.pageUrl = `https://pinandpop.com/pins/${encodeURIComponent(row.source_record_id)}`;
      }
      out[row.pin_id] = ref;
    }
    return out;
  }

  async getContributedImageUrl(storagePath: string): Promise<string> {
    const { data, error } = await this.client.storage
      .from('pin-contributed-images')
      .createSignedUrl(storagePath, 3600);
    if (error || !data?.signedUrl) throw new Error(`Could not generate image URL: ${error?.message ?? 'unknown'}`);
    return data.signedUrl;
  }

  async getContributedRawImageUrl(rawStoragePath: string): Promise<string> {
    const { data, error } = await this.client.storage
      .from('pin-contributed-raw')
      .createSignedUrl(rawStoragePath, 3600);
    if (error || !data?.signedUrl) throw new Error(`Could not generate raw image URL: ${error?.message ?? 'unknown'}`);
    return data.signedUrl;
  }

  async hasPendingContributedImage(userId: string, pinId: string): Promise<boolean> {
    const { data: pinRow, error: pinErr } = await this.client
      .from('pins')
      .select('id')
      .eq('pinhunt_id', pinId)
      .maybeSingle();
    if (pinErr) throw new Error(pinErr.message);
    if (!pinRow) return false;

    const { count, error } = await this.client
      .from('pin_images')
      .select('id', { count: 'exact', head: true })
      .eq('pin_id', (pinRow as { id: string }).id)
      .eq('uploaded_by', userId)
      .eq('status', 'pending');
    if (error) throw new Error(error.message);
    return (count ?? 0) > 0;
  }

  // ── Feature flags & catalogue photo coverage ─────────────────────────────────

  async canAccessFeature(key: FeatureKey): Promise<boolean> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('can_access_feature', { p_key: key });
    if (error) return false;
    return data === true;
  }

  // ── Paged coverage (migration 077), with an on-device fallback ──────────
  /** null until a 077 call fails as "function missing"; then the 048 rows, loaded once. */
  private coverageFallback: Promise<CatalogueImageCoverage[]> | null = null;
  private coverage077 = true;

  private async coverageRpc<T>(fn: string, args: Record<string, unknown>, local: (all: CatalogueImageCoverage[]) => T): Promise<{ data: unknown; local: T | null }> {
    if (this.coverage077) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (this.client as any).rpc(fn, args);
      if (!error) return { data, local: null };
      if (error.code !== 'PGRST202' && error.code !== '42883') throw new Error(error.message);
      this.coverage077 = false;
    }
    this.coverageFallback ??= this.getCatalogueImageCoverage().catch(e => { this.coverageFallback = null; throw e; });
    return { data: null, local: local(await this.coverageFallback) };
  }

  /** False once the database says catalogue_coverage_page has no p_sort (088 not applied). */
  private coverageSort = true;

  async getCatalogueCoveragePage(q: CoveragePageQuery): Promise<CoveragePage> {
    const args: Record<string, unknown> = {
      p_ids: q.ids ?? null,
      // The database uses at most 100 characters (migration 106); send no more.
      p_query: q.query?.trim().slice(0, 100).trim() || null,
      p_filter: q.filter ?? 'all',
      p_year: q.year ?? null,
      p_origin: q.origin ?? null,
      p_character: q.character ?? null,
      p_set: q.set ?? null,
      p_offset: q.offset,
      p_limit: q.limit,
    };
    const wantNewest = q.sort === 'newest';
    if (wantNewest && this.coverageSort && this.coverage077) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (this.client as any).rpc('catalogue_coverage_page', { ...args, p_sort: 'newest' });
      if (!error) return coveragePageFromDb(data, 'newest');
      if (error.code !== 'PGRST202' && error.code !== '42883') throw new Error(error.message);
      // 077 without 088: ask again without p_sort (set order). If 077 is missing too, coverageRpc falls back.
      this.coverageSort = false;
    }
    const { data, local } = await this.coverageRpc('catalogue_coverage_page', args, all => coveragePageLocal(all, q));
    if (local) return local;
    return coveragePageFromDb(data, 'set');
  }

  async getCatalogueCoverageSummary(facets: CoverageFacets, ownedIds: string[], facet: CoverageFacetKey | null = null): Promise<CoverageSummary> {
    const { data, local } = await this.coverageRpc('catalogue_coverage_summary', {
      p_year: facets.year ?? null,
      p_origin: facets.origin ?? null,
      p_character: facets.character ?? null,
      p_set: facets.set ?? null,
      p_owned: ownedIds,
      p_facet: facet,
    }, all => coverageSummaryLocal(all, facets, ownedIds, facet));
    if (local) return local;
    const d = (data ?? {}) as { stats?: Partial<CoverageSummary['stats']>; facet?: Array<{ value: string; count: number }> | null };
    const s = d.stats ?? {};
    return {
      stats: {
        total: s.total ?? 0, withPhoto: s.withPhoto ?? 0, community: s.community ?? 0, reference: s.reference ?? 0,
        needs: s.needs ?? 0, pending: s.pending ?? 0, mine: s.mine ?? 0, info: s.info ?? 0, back: s.back ?? 0,
      },
      facet: d.facet ?? null,
    };
  }

  async getCatalogueCoverageSetTotals(sets: string[]): Promise<Record<string, { total: number; withPhoto: number }>> {
    if (!sets.length) return {};
    const { data, local } = await this.coverageRpc('catalogue_coverage_set_totals', { p_sets: sets }, all => coverageSetTotalsLocal(all, sets));
    if (local) return local;
    const out: Record<string, { total: number; withPhoto: number }> = {};
    for (const r of (data ?? []) as Array<{ set_name: string; total: number; with_photo: number }>) {
      out[r.set_name] = { total: r.total, withPhoto: r.with_photo };
    }
    return out;
  }

  async getCatalogueImageCoverage(): Promise<CatalogueImageCoverage[]> {
    // PostgREST caps rows per request, so page through the function's
    // (deterministically ordered) result.
    const PAGE = 1000;
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; ; from += PAGE) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (this.client as any)
        .rpc('get_catalogue_image_coverage')
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as Record<string, unknown>[];
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows.map(coverageRowFromDb);
  }

  async getFeatureFlags(): Promise<FeatureFlag[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any)
      .from('feature_flags')
      .select('key, audience, description')
      .order('key');
    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(row => ({
      key: row.key as FeatureKey,
      audience: row.audience as FeatureAudience,
      description: (row.description as string | null) ?? undefined,
    }));
  }

  async setFeatureAudience(key: FeatureKey, audience: FeatureAudience): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any)
      .from('feature_flags')
      .update({ audience, updated_at: new Date().toISOString() })
      .eq('key', key)
      .select('key');
    if (error) throw new Error(error.message);
    // RLS silently filters a non-creator's update to zero rows.
    if (!data || data.length === 0) throw new Error('Only the App Creator can change feature rollouts.');
  }

  // ── Access levels ────────────────────────────────────────────────────────────

  async getMyAccess(): Promise<MyAccess> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('get_my_access');
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
    if (error || !row) return { isAppCreator: false, isAdmin: false, isContributor: false };
    return {
      isAppCreator: row.is_app_creator === true,
      isAdmin: row.is_admin === true,
      isContributor: row.is_contributor === true,
    };
  }

  async listUserAccess(query: string): Promise<UserAccess[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('list_user_access', { p_query: query });
    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(row => ({
      id: row.id as string,
      username: (row.username as string | null) ?? undefined,
      displayName: safeDisplayName(row.display_name),
      avatarUrl: (row.avatar_url as string | null) ?? undefined,
      isAppCreator: row.is_app_creator === true,
      isAdmin: row.is_admin === true,
      isContributor: row.is_contributor === true,
    }));
  }

  async setUserAccess(userId: string, access: { isAdmin: boolean; isContributor: boolean }): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (this.client as any).rpc('set_user_access', {
      p_user: userId,
      p_is_admin: access.isAdmin,
      p_is_contributor: access.isContributor,
    });
    if (error) throw new Error(error.message);
  }

  // ── Trade ratings & for-trade discovery ─────────────────────────────────────

  // ── For Trade reads (migration 117) ───────────────────────────────────────
  // Other collectors' For Trade rows are read through SECURITY DEFINER
  // functions that return public inventory fields only. Until 117 is applied
  // (PGRST202 / 42883), each read falls back to the old direct user_pins
  // query, which selects the same few columns.

  private async pinTraderIds(pinhuntId: string): Promise<string[] | null> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('get_pin_trader_ids', { p_pinhunt_id: pinhuntId });
    if (!error) return ((data ?? []) as { user_id: string }[]).map(r => r.user_id);
    if (!isMissingFunctionError(error)) return null;

    // Fallback (117 not applied). Callers pass the public pinhunt_id;
    // user_pins.pin_id is the internal UUID.
    const { data: pinRow, error: pinRowErr } = await this.client
      .from('pins')
      .select('id')
      .eq('pinhunt_id', pinhuntId)
      .maybeSingle();
    if (pinRowErr || !pinRow) return null;
    const { data: pinData, error: pinErr } = await this.client
      .from('user_pins')
      .select('user_id')
      .eq('pin_id', (pinRow as { id: string }).id)
      .eq('status', 'for_trade');
    if (pinErr || !pinData) return null;
    return (pinData as { user_id: string }[]).map(r => r.user_id);
  }

  async getUsersWithPinForTrade(pinId: string): Promise<TraderProfile[]> {
    // 1. Ids of collectors with this pin For Trade. Migration 117's function
    //    returns ids only; before it is applied, the old direct read.
    const userIds = await this.pinTraderIds(pinId);
    if (!userIds || userIds.length === 0) return [];

    // 2. Fetch their profiles (only users who have set a username = public)
    const { data: profileData, error: profileErr } = await this.client
      .from('profiles')
      .select('id, username, display_name, avatar_url, bio, trading_region, international_trading_enabled, town, county, open_to_local_trades, open_to_postal_trades, happy_to_travel')
      .in('id', userIds)
      .not('username', 'is', null);

    if (profileErr || !profileData || profileData.length === 0) return [];

    // 3. Fetch all ratings for these users in one query
    const { data: ratingData } = await this.client
      .from('trade_ratings')
      .select('ratee_id, is_positive')
      .in('ratee_id', userIds);

    const ratingMap = new Map<string, { positive: number; total: number }>();
    ((ratingData ?? []) as { ratee_id: string; is_positive: boolean }[]).forEach(r => {
      const cur = ratingMap.get(r.ratee_id) ?? { positive: 0, total: 0 };
      ratingMap.set(r.ratee_id, { positive: cur.positive + (r.is_positive ? 1 : 0), total: cur.total + 1 });
    });

    return (profileData as Record<string, unknown>[]).map(p => ({
      id: p.id as string,
      username: p.username as string,
      displayName: safeDisplayName(p.display_name),
      avatarUrl: (p.avatar_url as string | null) ?? undefined,
      bio: (p.bio as string | null) ?? undefined,
      tradingRegion: (p.trading_region as string | null) ?? undefined,
      internationalTradingEnabled: (p.international_trading_enabled as boolean) ?? false,
      town: (p.town as string | null) ?? undefined,
      county: (p.county as string | null) ?? undefined,
      openToLocalTrades: (p.open_to_local_trades as boolean) ?? false,
      openToPostalTrades: (p.open_to_postal_trades as boolean) ?? false,
      happyToTravel: (p.happy_to_travel as boolean) ?? false,
      positiveRatings: ratingMap.get(p.id as string)?.positive ?? 0,
      totalRatings: ratingMap.get(p.id as string)?.total ?? 0,
    }));
  }

  async getForTradeInventory(input: GetForTradeInventoryInput): Promise<ForTradeInventoryItem[]> {
    const { pinIds, limit } = input;
    if (pinIds && pinIds.length === 0) return [];

    // Migration 117: pin + username per listing, the caller's own left out.
    // At most 1000 ids per call, so long pin lists go in batches of 500.
    type RpcRow = { pinhunt_id: string; title: string; image_url: string | null; collection: string | null; trader_id: string; trader_username: string };
    const batches: (string[] | null)[] = [];
    if (pinIds) {
      const unique = [...new Set(pinIds)];
      for (let i = 0; i < unique.length; i += FOR_TRADE_ID_BATCH) batches.push(unique.slice(i, i + FOR_TRADE_ID_BATCH));
    } else {
      batches.push(null);
    }
    const rpcRows: RpcRow[] = [];
    let missingFunction = false;
    for (const batch of batches) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (this.client as any).rpc('get_for_trade_inventory', {
        p_pinhunt_ids: batch,
        p_limit: limit ?? 500,
      });
      if (error) {
        if (isMissingFunctionError(error)) { missingFunction = true; break; }
        return [];
      }
      rpcRows.push(...((data ?? []) as RpcRow[]));
    }
    if (!missingFunction) {
      return rpcRows.map(r => ({
        pinId: r.pinhunt_id,
        title: r.title,
        imageUrl: r.image_url ?? undefined,
        collection: r.collection ?? undefined,
        traderId: r.trader_id,
        traderUsername: r.trader_username,
      }));
    }
    return this.getForTradeInventoryDirect(input);
  }

  /** Pre-117 read of other collectors' For Trade rows (fallback only). */
  private async getForTradeInventoryDirect(input: GetForTradeInventoryInput): Promise<ForTradeInventoryItem[]> {
    const { viewerId, pinIds, limit } = input;

    // Resolve app-facing pinhunt_ids → internal UUIDs when a pin list is given.
    let pinUuidToPinhuntId: Map<string, string> | null = null;
    if (pinIds) {
      if (pinIds.length === 0) return [];
      const { data: pinRows, error: pinRowsErr } = await this.client
        .from('pins')
        .select('id, pinhunt_id')
        .in('pinhunt_id', pinIds);
      if (pinRowsErr || !pinRows || pinRows.length === 0) return [];
      pinUuidToPinhuntId = new Map((pinRows as { id: string; pinhunt_id: string }[]).map(r => [r.id, r.pinhunt_id]));
    }

    let query = this.client
      .from('user_pins')
      .select('pin_id, user_id, pins(pinhunt_id, title, image_url, collection)')
      .eq('status', 'for_trade')
      .neq('user_id', viewerId);

    query = pinUuidToPinhuntId
      ? query.in('pin_id', [...pinUuidToPinhuntId.keys()])
      : query.limit(limit ?? 500);

    const { data: rows, error } = await query;
    if (error || !rows || rows.length === 0) return [];

    const userIds = [...new Set((rows as { user_id: string }[]).map(r => r.user_id))];
    const { data: profileData } = await this.client
      .from('profiles')
      .select('id, username')
      .in('id', userIds)
      .not('username', 'is', null);
    const usernameById = new Map(((profileData ?? []) as { id: string; username: string }[]).map(p => [p.id, p.username]));

    type Row = { pin_id: string; user_id: string; pins: { pinhunt_id: string; title: string; image_url: string | null; collection: string | null } | null };
    return (rows as Row[])
      .filter(r => r.pins && usernameById.has(r.user_id))
      .map(r => ({
        pinId: r.pins!.pinhunt_id,
        title: r.pins!.title,
        imageUrl: r.pins!.image_url ?? undefined,
        collection: r.pins!.collection ?? undefined,
        traderId: r.user_id,
        traderUsername: usernameById.get(r.user_id)!,
      }));
  }

  async getCollectorForTradePins(username: string): Promise<CollectorForTradePin[]> {
    // Migration 117: pin fields only, public/unblocked collectors only.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error: rpcError } = await (this.client as any).rpc('get_collector_for_trade_pins', {
      p_username: username.toLowerCase(),
    });
    if (!rpcError) {
      type RpcRow = { pinhunt_id: string; title: string; image_url: string | null; collection: string | null };
      return ((data ?? []) as RpcRow[]).map(r => ({
        pinId: r.pinhunt_id,
        title: r.title,
        imageUrl: r.image_url ?? undefined,
        collection: r.collection ?? undefined,
      }));
    }
    if (!isMissingFunctionError(rpcError)) return [];

    // Fallback (117 not applied).
    // Same visibility rule as getPublicProfile: a private profile shows nothing.
    const { data: profile, error: profileErr } = await this.client
      .from('profiles')
      .select('id')
      .eq('username', username.toLowerCase())
      .eq('profile_visibility', 'public')
      .not('username', 'is', null)
      .maybeSingle();
    if (profileErr || !profile) return [];

    // Only for_trade rows: other collectors' owned and ISO pins stay private
    // (RLS user_pins_for_trade_read allowed exactly these rows until
    // migration 122 dropped it; this fallback only runs without 117's functions).
    const { data: rows, error } = await this.client
      .from('user_pins')
      .select('pin_id, pins(pinhunt_id, title, image_url, collection)')
      .eq('user_id', (profile as { id: string }).id)
      .eq('status', 'for_trade')
      .limit(500);
    if (error || !rows) return [];

    type Row = { pin_id: string; pins: { pinhunt_id: string; title: string; image_url: string | null; collection: string | null } | null };
    return (rows as unknown as Row[])
      .filter(r => r.pins)
      .map(r => ({
        pinId: r.pins!.pinhunt_id,
        title: r.pins!.title,
        imageUrl: r.pins!.image_url ?? undefined,
        collection: r.pins!.collection ?? undefined,
      }));
  }

  // ── Profile wall (migration 123) ───────────────────────────────────────────

  async getMyWall(userId: string, options?: { before?: string; limit?: number }): Promise<WallPhoto[]> {
    let query = this.client
      .from('wall_photos')
      .select('id, image_path, caption, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(clampWallLimit(options?.limit));
    if (options?.before) query = query.lt('created_at', options.before);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return ((data ?? []) as WallRow[]).map(rowToWallPhoto);
  }

  async getCollectorWall(username: string, options?: { before?: string; limit?: number }): Promise<WallPhoto[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('get_collector_wall', {
      p_username: username.toLowerCase(),
      p_before: options?.before ?? null,
      p_limit: clampWallLimit(options?.limit),
    });
    if (error) {
      // 123 not applied yet: no wall, rather than an error on every profile.
      if (isMissingFunctionError(error)) return [];
      throw new Error(error.message);
    }
    return ((data ?? []) as WallRow[]).map(rowToWallPhoto);
  }

  async getWallPhoto(id: string): Promise<WallPhotoDetail | null> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('get_wall_photo', { p_id: id });
    if (error) {
      if (isMissingFunctionError(error)) return null;
      throw new Error(error.message);
    }
    const row = (Array.isArray(data) ? data[0] : data) as
      | (WallRow & { user_id: string; owner_username: string | null; owner_avatar_url: string | null })
      | null
      | undefined;
    if (!row) return null;
    return {
      ...rowToWallPhoto(row),
      userId: row.user_id,
      ownerUsername: row.owner_username ?? undefined,
      ownerAvatarUrl: row.owner_avatar_url ?? undefined,
    };
  }

  async addWallPhoto(userId: string, input: AddWallPhotoInput): Promise<WallPhoto> {
    const caption = input.caption?.trim();
    const { data, error } = await this.client
      .from('wall_photos')
      .insert({ user_id: userId, image_path: input.imagePath, caption: caption ? caption : null })
      .select('id, image_path, caption, created_at')
      .single();
    // Keep the Postgres/PostgREST code so the app can say why it failed.
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return rowToWallPhoto(data as WallRow);
  }

  async deleteWallPhoto(id: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('wall_photos')
      .delete()
      .eq('id', id)
      .select('image_path');
    if (error) throw new Error(error.message);
    const row = (data as { image_path: string }[] | null)?.[0];
    return row?.image_path ?? null;
  }

  // ── Wall likes, comments and reports (migration 124) ─────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private wallRpc(name: string, args: Record<string, unknown>): Promise<{ data: any; error: { code?: string; message: string } | null }> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (this.client as any).rpc(name, args);
  }

  async getWallPhotoSocial(photoId: string): Promise<WallPhotoSocial | null> {
    const { data, error } = await this.wallRpc('get_wall_photo_social', { p_photo: photoId });
    if (error) {
      if (isMissingFunctionError(error)) return null;
      throw new Error(error.message);
    }
    const row = (Array.isArray(data) ? data[0] : data) as WallSocialRow | undefined;
    return row ? rowToWallSocial(row) : null;
  }

  async setWallPhotoLike(photoId: string, liked: boolean): Promise<WallPhotoSocial> {
    const { data, error } = await this.wallRpc('set_wall_photo_like', { p_photo: photoId, p_liked: liked });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as WallSocialRow | undefined;
    if (!row) throw new Error('Photo not available.');
    return rowToWallSocial(row);
  }

  async getWallPhotoComments(photoId: string): Promise<WallPhotoComment[]> {
    const { data, error } = await this.wallRpc('get_wall_photo_comments', { p_photo: photoId });
    if (error) {
      if (isMissingFunctionError(error)) return [];
      throw new Error(error.message);
    }
    return ((data ?? []) as WallCommentRow[]).map(rowToWallComment);
  }

  async addWallPhotoComment(photoId: string, body: string): Promise<WallPhotoComment> {
    const { data, error } = await this.wallRpc('add_wall_photo_comment', { p_photo: photoId, p_body: body });
    if (error) throw new Error(error.message);
    const row = (Array.isArray(data) ? data[0] : data) as WallCommentRow | undefined;
    if (!row) throw new Error('Could not add the comment.');
    return rowToWallComment(row);
  }

  async deleteWallPhotoComment(commentId: string): Promise<void> {
    const { data, error } = await this.wallRpc('delete_wall_photo_comment', { p_comment: commentId });
    if (error) throw new Error(error.message);
    if (data === false) throw new Error('Could not delete the comment.');
  }

  async reportWallContent(input: { photoId: string; commentId?: string; reason?: string }): Promise<void> {
    const { error } = await this.wallRpc('report_wall_content', {
      p_photo: input.photoId,
      p_comment: input.commentId ?? null,
      p_reason: input.reason ?? null,
    });
    if (error) throw new Error(error.message);
  }

  async getReportedWallContent(): Promise<ReportedWallContent[]> {
    const { data, error } = await this.wallRpc('get_reported_wall_content', {});
    if (error) {
      if (isMissingFunctionError(error)) return [];
      throw new Error(error.message);
    }
    type Row = {
      photo_id: string; comment_id: string | null; image_path: string; comment_body: string | null;
      author_id: string; author_username: string | null; author_avatar_url: string | null;
      content_created_at: string; report_count: number; reasons: string[] | null; latest_report_at: string;
    };
    return ((data ?? []) as Row[]).map(r => ({
      photoId: r.photo_id,
      commentId: r.comment_id ?? undefined,
      imagePath: r.image_path,
      commentBody: r.comment_body ?? undefined,
      authorId: r.author_id,
      authorUsername: r.author_username ?? undefined,
      authorAvatarUrl: r.author_avatar_url ?? undefined,
      contentCreatedAt: r.content_created_at,
      reportCount: Number(r.report_count),
      reasons: r.reasons ?? [],
      latestReportAt: r.latest_report_at,
    }));
  }

  async dismissWallReports(input: { photoId: string; commentId?: string }): Promise<void> {
    const { error } = await this.wallRpc('dismiss_wall_reports', {
      p_photo: input.photoId,
      p_comment: input.commentId ?? null,
    });
    if (error) throw new Error(error.message);
  }

  // ── Walls feed and wall activity (migration 125) ─────────────────────────

  async getWallsFeed(options?: { before?: string; limit?: number }): Promise<WallFeedItem[]> {
    const { data, error } = await this.wallRpc('get_walls_feed', {
      p_before: options?.before ?? null,
      p_limit: Math.min(Math.max(Math.floor(options?.limit ?? 20), 1), 30),
    });
    if (error) {
      if (isMissingFunctionError(error)) return [];
      throw new Error(error.message);
    }
    type Row = WallRow & WallSocialRow & { user_id: string; owner_username: string | null; owner_avatar_url: string | null };
    return ((data ?? []) as Row[]).map(r => ({
      ...rowToWallPhoto(r),
      ...rowToWallSocial(r),
      userId: r.user_id,
      ownerUsername: r.owner_username ?? undefined,
      ownerAvatarUrl: r.owner_avatar_url ?? undefined,
    }));
  }

  async getWallActivity(): Promise<WallActivityItem[]> {
    const { data, error } = await this.wallRpc('get_wall_activity', { p_limit: 50 });
    if (error) {
      if (isMissingFunctionError(error)) return [];
      throw new Error(error.message);
    }
    type Row = {
      kind: string; photo_id: string; image_path: string; actor_id: string;
      actor_username: string | null; actor_avatar_url: string | null; other_count: number;
      comment_id: string | null; body: string | null; created_at: string; unread: boolean;
    };
    return ((data ?? []) as Row[]).map(r => ({
      kind: r.kind === 'comment' ? 'comment' : 'like',
      photoId: r.photo_id,
      imagePath: r.image_path,
      actorId: r.actor_id,
      actorUsername: r.actor_username ?? undefined,
      actorAvatarUrl: r.actor_avatar_url ?? undefined,
      otherCount: Number(r.other_count ?? 0),
      commentId: r.comment_id ?? undefined,
      body: r.body ?? undefined,
      createdAt: r.created_at,
      unread: r.unread === true,
    }));
  }

  async getWallActivityUnreadCount(): Promise<number> {
    const { data, error } = await this.wallRpc('get_wall_activity_unread_count', {});
    if (error) {
      if (isMissingFunctionError(error)) return 0;
      throw new Error(error.message);
    }
    return Number(data ?? 0) || 0;
  }

  async markWallActivitySeen(): Promise<void> {
    const { error } = await this.wallRpc('mark_wall_activity_seen', {});
    if (error && !isMissingFunctionError(error)) throw new Error(error.message);
  }

  async getTraderRating(userId: string): Promise<{ positive: number; total: number }> {
    const { data, error } = await this.client
      .from('trade_ratings')
      .select('is_positive')
      .eq('ratee_id', userId);

    if (error || !data) return { positive: 0, total: 0 };
    const rows = data as { is_positive: boolean }[];
    return { positive: rows.filter(r => r.is_positive).length, total: rows.length };
  }

  async createTradeRating(input: CreateTradeRatingInput): Promise<TradeRating> {
    const { data, error } = await (this.client as any).rpc('trade_rate', {
      p_trade_id: input.tradeId,
      p_is_positive: input.isPositive,
      p_comment: input.comment ?? null,
    });

    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    const row = data as Record<string, unknown>;
    return {
      id: row.id as string,
      tradeId: (row.trade_id as string | null) ?? undefined,
      raterId: row.rater_id as string,
      rateeId: row.ratee_id as string,
      isPositive: row.is_positive as boolean,
      comment: (row.comment as string | null) ?? undefined,
      createdAt: row.created_at as string,
    };
  }

  async hasRatedTrade(tradeId: string, raterId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('trade_ratings')
      .select('id')
      .eq('trade_id', tradeId)
      .eq('rater_id', raterId)
      .limit(1);
    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', error.message, error);
    return ((data ?? []) as unknown[]).length > 0;
  }

  // ── Nearby collectors (migration 007) ────────────────────────────────────────

  async getNearbyCollectors(input: GetNearbyCollectorsInput): Promise<NearbyCollector[]> {
    // The RPC reads the viewer's own coords server-side — we never pass lat/lng.
    const { data, error } = await this.client.rpc('get_collectors_nearby', {
      p_viewer_id: input.viewerId,
      p_radius_miles: input.radiusMiles,
    });

    if (error) throw new Error(error.message);
    if (!data) return [];

    return (data as Array<Record<string, unknown>>).map(row => ({
      id: row.id as string,
      username: row.username as string,
      avatarUrl: (row.avatar_url as string | null) ?? undefined,
      bio: (row.bio as string | null) ?? undefined,
      town: (row.town as string | null) ?? undefined,
      county: (row.county as string | null) ?? undefined,
      distanceBand: row.distance_band as string,
      distanceSortKey: row.distance_sort_key as number,
      openToLocalTrades: (row.open_to_local_trades as boolean) ?? false,
      openToPostalTrades: (row.open_to_postal_trades as boolean) ?? false,
      happyToTravel: (row.happy_to_travel as boolean) ?? false,
      forTradeCount: (row.for_trade_count as number) ?? 0,
      wantedCount: (row.wanted_count as number) ?? 0,
      pinsTheyHaveIWant: (row.pins_they_have_i_want as number) ?? 0,
      pinsIHaveTheyWant: (row.pins_i_have_they_want as number) ?? 0,
      matchScore: (row.match_score as number) ?? 0,
      lastActiveAt: (row.last_active_at as string | null) ?? undefined,
      positiveRatings: (row.positive_ratings as number) ?? 0,
      totalRatings: (row.total_ratings as number) ?? 0,
    }));
  }

  async getPotentialTrades(input: GetPotentialTradesInput): Promise<PotentialTradePin[]> {
    const { data, error } = await this.client.rpc('get_potential_trades', {
      p_viewer_id: input.viewerId,
      p_collector_id: input.collectorId,
    });

    if (error) throw new Error(error.message);
    if (!data) return [];

    return (data as Array<Record<string, unknown>>).map(row => ({
      direction: row.direction as PotentialTradePin['direction'],
      pinId: row.pin_id as string,
      pinhuntId: row.pinhunt_id as string,
      title: row.title as string,
      imageUrl: (row.image_url as string | null) ?? undefined,
    }));
  }

  // ── Community posts ─────────────────────────────────────────────────────────

  private rowToCommunityPost(row: Record<string, unknown>): CommunityPost {
    const authorRow = row.profiles as Record<string, unknown> | null;
    const pinRow = row.pins as Record<string, unknown> | null;
    return {
      id: row.id as string,
      authorId: row.author_id as string,
      postType: row.post_type as CommunityPostType,
      body: row.body as string,
      photos: (row.photos as string[] | null) ?? [],
      linkedPinId: (row.linked_pin_id as string | null) ?? undefined,
      authorProfile: authorRow
        ? {
            id: authorRow.id as string,
            username: authorRow.username as string,
            displayName: safeDisplayName(authorRow.display_name),
            avatarUrl: (authorRow.avatar_url as string | null) ?? undefined,
            bio: (authorRow.bio as string | null) ?? undefined,
            tradingRegion: (authorRow.trading_region as string | null) ?? undefined,
            internationalTradingEnabled: (authorRow.international_trading_enabled as boolean) ?? false,
            openToLocalTrades: (authorRow.open_to_local_trades as boolean) ?? false,
            openToPostalTrades: (authorRow.open_to_postal_trades as boolean) ?? false,
            happyToTravel: (authorRow.happy_to_travel as boolean) ?? false,
            isAdmin: (authorRow.is_admin as boolean) ?? false,
          }
        : undefined,
      linkedPin: pinRow
        ? {
            id: pinRow.pinhunt_id as string,
            title: pinRow.title as string,
            brand: pinRow.brand as string,
            imageUrl: (pinRow.image_url as string | null) ?? undefined,
          }
        : undefined,
      commentCount: (row.comment_count as number | null) ?? undefined,
      publicSlug: (row.public_slug as string | null) ?? undefined,
      shareImageUrl: (row.share_image_url as string | null) ?? undefined,
      shareCount: (row.share_count as number | null) ?? undefined,
      priceText: (row.price_text as string | null) ?? undefined,
      lookingFor: (row.looking_for as string | null) ?? undefined,
      locationText: (row.location_text as string | null) ?? undefined,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  async getCommunityFeed(options?: { postType?: string; limit?: number; offset?: number }): Promise<CommunityPost[]> {
    let query = this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('community_posts')
      .select(`
        *,
        profiles(id, username, display_name, avatar_url, trading_region, international_trading_enabled, is_admin),
        pins(pinhunt_id, title, brand, image_url)
      `)
      .order('created_at', { ascending: false });

    if (options?.postType) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      query = (query as any).eq('post_type', options.postType);
    }
    const limit = options?.limit ?? 30;
    const offset = options?.offset ?? 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    query = (query as any).range(offset, offset + limit - 1);

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(r => this.rowToCommunityPost(r));
  }

  async getCommunityPost(postId: string): Promise<CommunityPost | null> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('community_posts')
      .select(`
        *,
        profiles(id, username, display_name, avatar_url, trading_region, international_trading_enabled, is_admin),
        pins(pinhunt_id, title, brand, image_url)
      `)
      .eq('id', postId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return null;
    return this.rowToCommunityPost(data as Record<string, unknown>);
  }

  async createCommunityPost(authorId: string, input: CreateCommunityPostInput): Promise<CommunityPost> {
    // Resolve pinhunt_id to internal UUID if provided
    let linkedPinUuid: string | null = null;
    if (input.linkedPinId) {
      const { data: pinRow } = await this.client
        .from('pins')
        .select('id')
        .eq('pinhunt_id', input.linkedPinId)
        .maybeSingle();
      if (pinRow) linkedPinUuid = (pinRow as { id: string }).id;
    }

    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('community_posts')
      .insert({
        author_id: authorId,
        post_type: input.postType,
        body: input.body,
        photos: input.photos ?? [],
        linked_pin_id: linkedPinUuid,
        price_text: input.priceText ?? null,
        looking_for: input.lookingFor ?? null,
        location_text: input.locationText ?? null,
      })
      .select(`
        *,
        profiles(id, username, display_name, avatar_url, trading_region, international_trading_enabled, is_admin),
        pins(pinhunt_id, title, brand, image_url)
      `)
      .single();

    if (error) throw new Error(error.message);
    return this.rowToCommunityPost(data as Record<string, unknown>);
  }

  async updateCommunityPost(postId: string, input: UpdateCommunityPostInput): Promise<CommunityPost> {
    // If photos are being replaced, fetch the current list first so removed
    // photos can be cleaned out of storage afterwards.
    let previousPhotos: string[] = [];
    if (input.photos !== undefined) {
      const { data: existing, error: fetchError } = await this.client
        .from('community_posts')
        .select('photos')
        .eq('id', postId)
        .maybeSingle();
      if (fetchError) throw new Error(fetchError.message);
      previousPhotos = (existing?.photos as string[] | null) ?? [];
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.postType !== undefined) updates.post_type = input.postType;
    if (input.body !== undefined) updates.body = input.body;
    if (input.photos !== undefined) updates.photos = input.photos;

    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('community_posts')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .update(updates as any)
      .eq('id', postId)
      .select(`
        *,
        profiles(id, username, display_name, avatar_url, trading_region, international_trading_enabled, is_admin),
        pins(pinhunt_id, title, brand, image_url)
      `)
      .single();

    if (error) throw new Error(error.message);

    // Best-effort: delete photos that were removed from the post.
    if (input.photos !== undefined) {
      const kept = new Set(input.photos);
      const removed = previousPhotos.filter(url => !kept.has(url));
      if (removed.length > 0) {
        const BUCKET = 'community-photos';
        const MARKER = `/${BUCKET}/`;
        const paths = removed
          .map(url => {
            const idx = url.indexOf(MARKER);
            return idx !== -1 ? url.slice(idx + MARKER.length) : null;
          })
          .filter((p): p is string => p !== null && p.length > 0);
        if (paths.length > 0) {
          // Ignore storage errors — the post row is already updated.
          await this.client.storage.from(BUCKET).remove(paths);
        }
      }
    }

    return this.rowToCommunityPost(data as Record<string, unknown>);
  }

  async deleteCommunityPost(postId: string): Promise<void> {
    // Fetch the post first so we can clean up any stored photos.
    const { data: postData, error: fetchError } = await this.client
      .from('community_posts')
      .select('photos')
      .eq('id', postId)
      .maybeSingle();

    if (fetchError) throw new Error(fetchError.message);

    // Delete the DB row.
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('community_posts')
      .delete()
      .eq('id', postId);
    if (error) throw new Error(error.message);

    // Best-effort: remove storage objects for any photos attached to the post.
    // Photos are stored as full public URLs; extract the object path (the part
    // after `/community-photos/`) so we can call storage.remove().
    const photos = (postData?.photos as string[] | null) ?? [];
    if (photos.length > 0) {
      const BUCKET = 'community-photos';
      const MARKER = `/${BUCKET}/`;
      const paths = photos
        .map(url => {
          const idx = url.indexOf(MARKER);
          return idx !== -1 ? url.slice(idx + MARKER.length) : null;
        })
        .filter((p): p is string => p !== null && p.length > 0);

      if (paths.length > 0) {
        // Ignore storage errors — the DB row is already gone and RLS may
        // prevent an admin from deleting another user's files anyway.
        await this.client.storage.from(BUCKET).remove(paths);
      }
    }
  }

  // ── Post comments ─────────────────────────────────────────────────────────────

  private rowToPostComment(row: Record<string, unknown>): PostComment {
    const authorRow = row.profiles as Record<string, unknown> | null;
    return {
      id: row.id as string,
      postId: row.post_id as string,
      authorId: row.author_id as string,
      body: row.body as string,
      authorProfile: authorRow
        ? {
            id: authorRow.id as string,
            username: authorRow.username as string,
            displayName: safeDisplayName(authorRow.display_name),
            avatarUrl: (authorRow.avatar_url as string | null) ?? undefined,
            bio: (authorRow.bio as string | null) ?? undefined,
            tradingRegion: (authorRow.trading_region as string | null) ?? undefined,
            internationalTradingEnabled: (authorRow.international_trading_enabled as boolean) ?? false,
            openToLocalTrades: (authorRow.open_to_local_trades as boolean) ?? false,
            openToPostalTrades: (authorRow.open_to_postal_trades as boolean) ?? false,
            happyToTravel: (authorRow.happy_to_travel as boolean) ?? false,
          }
        : undefined,
      createdAt: row.created_at as string,
    };
  }

  async getPostComments(postId: string): Promise<PostComment[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_comments')
      .select('*, profiles(id, username, display_name, avatar_url)')
      .eq('post_id', postId)
      .order('created_at', { ascending: true });

    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(r => this.rowToPostComment(r));
  }

  async createPostComment(postId: string, authorId: string, body: string): Promise<PostComment> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_comments')
      .insert({ post_id: postId, author_id: authorId, body })
      .select('*, profiles(id, username, display_name, avatar_url)')
      .single();

    if (error) throw new Error(error.message);
    return this.rowToPostComment(data as Record<string, unknown>);
  }

  async deletePostComment(commentId: string): Promise<void> {
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_comments')
      .delete()
      .eq('id', commentId);
    if (error) throw new Error(error.message);
  }

  // ── Post reports (moderation) ─────────────────────────────────────────────

  async reportCommunityPost(postId: string, reporterId: string, reason?: string): Promise<PostReport> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_reports' as any)
      .upsert(
        { post_id: postId, reporter_id: reporterId, reason: reason ?? null },
        { onConflict: 'post_id,reporter_id', ignoreDuplicates: false },
      )
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    const row = data as unknown as Record<string, unknown>;
    return {
      id: row.id as string,
      postId: row.post_id as string,
      reporterId: row.reporter_id as string,
      reason: (row.reason as string | null) ?? undefined,
      createdAt: row.created_at as string,
    };
  }

  async hasReportedPost(postId: string, reporterId: string): Promise<boolean> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_reports' as any)
      .select('id')
      .eq('post_id', postId)
      .eq('reporter_id', reporterId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    return data != null;
  }

  async getPostReportSummaries(): Promise<PostReportSummary[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_reports' as any)
      .select('post_id, reason, created_at')
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);

    const byPost = new Map<string, PostReportSummary>();
    for (const r of (data ?? []) as unknown as Record<string, unknown>[]) {
      const postId = r.post_id as string;
      const reason = (r.reason as string | null) ?? undefined;
      const createdAt = r.created_at as string;
      const existing = byPost.get(postId);
      if (existing) {
        existing.reportCount += 1;
        if (createdAt > existing.latestReportAt) existing.latestReportAt = createdAt;
        if (reason && !existing.reasons.includes(reason)) existing.reasons.push(reason);
      } else {
        byPost.set(postId, {
          postId,
          reportCount: 1,
          latestReportAt: createdAt,
          reasons: reason ? [reason] : [],
        });
      }
    }
    // Most recently reported first
    return [...byPost.values()].sort((a, b) => b.latestReportAt.localeCompare(a.latestReportAt));
  }

  async dismissPostReports(postId: string): Promise<void> {
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('post_reports' as any)
      .delete()
      .eq('post_id', postId);
    if (error) throw new Error(error.message);
  }

  // ── Comment reports (moderation) ──────────────────────────────────────────

  async reportPostComment(commentId: string, reporterId: string, reason?: string): Promise<CommentReport> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('comment_reports' as any)
      .upsert(
        { comment_id: commentId, reporter_id: reporterId, reason: reason ?? null },
        { onConflict: 'comment_id,reporter_id', ignoreDuplicates: false },
      )
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    const row = data as unknown as Record<string, unknown>;
    return {
      id: row.id as string,
      commentId: row.comment_id as string,
      reporterId: row.reporter_id as string,
      reason: (row.reason as string | null) ?? undefined,
      createdAt: row.created_at as string,
    };
  }

  async getMyReportedCommentIds(commentIds: string[], reporterId: string): Promise<string[]> {
    if (commentIds.length === 0) return [];
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('comment_reports' as any)
      .select('comment_id')
      .eq('reporter_id', reporterId)
      .in('comment_id', commentIds);

    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as Record<string, unknown>[]).map(r => r.comment_id as string);
  }

  async getReportedComments(): Promise<ReportedComment[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('comment_reports' as any)
      .select('comment_id, reason, created_at, post_comments(*, profiles(id, username, display_name, avatar_url))')
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);

    const byComment = new Map<string, ReportedComment>();
    for (const r of (data ?? []) as unknown as Record<string, unknown>[]) {
      const commentId = r.comment_id as string;
      const reason = (r.reason as string | null) ?? undefined;
      const createdAt = r.created_at as string;
      const existing = byComment.get(commentId);
      if (existing) {
        existing.reportCount += 1;
        if (createdAt > existing.latestReportAt) existing.latestReportAt = createdAt;
        if (reason && !existing.reasons.includes(reason)) existing.reasons.push(reason);
      } else {
        const commentRow = r.post_comments as Record<string, unknown> | null;
        // Comment already deleted (reports cascade) — skip defensively.
        if (!commentRow) continue;
        byComment.set(commentId, {
          comment: this.rowToPostComment(commentRow),
          reportCount: 1,
          latestReportAt: createdAt,
          reasons: reason ? [reason] : [],
        });
      }
    }
    // Most recently reported first
    return [...byComment.values()].sort((a, b) => b.latestReportAt.localeCompare(a.latestReportAt));
  }

  // ── Blocks and user reports (migration 050) ─────────────────────────────────

  async blockUser(blockerId: string, blockedUserId: string): Promise<void> {
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_blocks' as any)
      .insert({ blocker_id: blockerId, blocked_id: blockedUserId });
    // Already blocked: the primary key rejects the duplicate, which is the
    // state the caller asked for.
    if (error && error.code !== UNIQUE_VIOLATION) throw new Error(error.message);
  }

  async unblockUser(blockerId: string, blockedUserId: string): Promise<void> {
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_blocks' as any)
      .delete()
      .eq('blocker_id', blockerId)
      .eq('blocked_id', blockedUserId);
    if (error) throw new Error(error.message);
  }

  async getBlockedUsers(blockerId: string): Promise<UserBlock[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_blocks' as any)
      .select('blocked_id, created_at, blocked:profiles!user_blocks_blocked_id_fkey(username, avatar_url)')
      .eq('blocker_id', blockerId)
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as Record<string, unknown>[]).map(r => {
      const profile = r.blocked as Record<string, unknown> | null;
      return {
        blockedUserId: r.blocked_id as string,
        username: (profile?.username as string | null) ?? undefined,
        avatarUrl: (profile?.avatar_url as string | null) ?? undefined,
        createdAt: r.created_at as string,
      };
    });
  }

  async reportUser(reporterId: string, input: ReportUserInput): Promise<UserReport> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_reports' as any)
      .insert({
        reporter_id: reporterId,
        reported_user_id: input.reportedUserId,
        message_id: input.messageId ?? null,
        reason: input.reason?.trim() || null,
      })
      .select('*')
      .single();

    if (!error) return rowToUserReport(data as unknown as Record<string, unknown>);
    if (error.code !== UNIQUE_VIOLATION) throw new Error(error.message);

    // Already reported: return the existing report.
    let existing = this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_reports' as any)
      .select('*')
      .eq('reporter_id', reporterId);
    existing = input.messageId
      ? existing.eq('message_id', input.messageId)
      : existing.eq('reported_user_id', input.reportedUserId).is('message_id', null);
    const { data: row, error: readError } = await existing.maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!row) throw new Error('Report could not be saved');
    return rowToUserReport(row as unknown as Record<string, unknown>);
  }

  async getUserReports(): Promise<UserReport[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_reports' as any)
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as Record<string, unknown>[]).map(rowToUserReport);
  }

  async dismissUserReport(reportId: string): Promise<void> {
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_reports' as any)
      .delete()
      .eq('id', reportId);
    if (error) throw new Error(error.message);
  }

  async getReportedMessage(reportId: string): Promise<ReportedMessageView> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (this.client as any).rpc('get_reported_message', { p_report_id: reportId });
    if (error) {
      if (error.code === 'PGRST202') {
        throw new PinRepositoryError('UPSTREAM_ERROR', 'Reported messages can\u2019t be shown yet.', error);
      }
      if (error.code === '42501') {
        throw new PinRepositoryError('CONFLICT', 'Only admins can see reported messages.', error);
      }
      throw new PinRepositoryError('UPSTREAM_ERROR', 'Could not load the reported message. Try again.', error);
    }
    return rowToReportedMessageView(data);
  }

  // ── Account suspensions (migration 050, #503) ────────────────────────────────

  async getSuspensions(): Promise<UserSuspension[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_suspensions' as any)
      .select('user_id, suspended_by, reason, created_at')
      .order('created_at', { ascending: false });
    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', 'Could not load suspended accounts.', error);
    return ((data ?? []) as unknown as Record<string, unknown>[]).map(row => ({
      userId: row.user_id as string,
      suspendedBy: (row.suspended_by as string | null) ?? undefined,
      reason: (row.reason as string | null) ?? undefined,
      createdAt: row.created_at as string,
    }));
  }

  async suspendUser(adminId: string, userId: string, reason?: string): Promise<void> {
    if (adminId === userId) {
      throw new PinRepositoryError('INVALID_INPUT', 'You can\u2019t suspend your own account.');
    }
    const trimmed = reason?.trim() || null;
    if (trimmed && trimmed.length > SUSPENSION_REASON_MAX) {
      throw new PinRepositoryError('INVALID_INPUT', `Keep the reason to ${SUSPENSION_REASON_MAX} characters or fewer.`);
    }
    const { error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_suspensions' as any)
      .insert({ user_id: userId, suspended_by: adminId, reason: trimmed } as never);
    if (!error) return;
    // Already suspended: the account is in the state asked for.
    if (error.code === UNIQUE_VIOLATION) return;
    if (error.code === '42501' || /row-level security/i.test(error.message)) {
      throw new PinRepositoryError(
        'CONFLICT',
        'You can\u2019t suspend this account. Only the App Creator can suspend an admin, and the App Creator\u2019s account can\u2019t be suspended in the app.',
        error,
      );
    }
    throw new PinRepositoryError('UPSTREAM_ERROR', 'Could not suspend the account. Try again.', error);
  }

  async liftSuspension(userId: string): Promise<void> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('user_suspensions' as any)
      .delete()
      .eq('user_id', userId)
      .select('user_id');
    if (error) throw new PinRepositoryError('UPSTREAM_ERROR', 'Could not lift the suspension. Try again.', error);
    // RLS hides a row it won't let you delete, so nothing comes back.
    if (!Array.isArray(data) || data.length === 0) {
      throw new PinRepositoryError(
        'CONFLICT',
        'This suspension couldn\u2019t be lifted. It may already be lifted, or it\u2019s your own (only the App Creator can lift that).',
      );
    }
  }

  // ── Conversations / DMs ──────────────────────────────────────────────────────

  private rowToConversation(row: Record<string, unknown>, currentUserId: string): Conversation {
    const isA = row.participant_a_id === currentUserId;
    const otherProfileRow = isA
      ? (row.participant_b_profile as Record<string, unknown> | null)
      : (row.participant_a_profile as Record<string, unknown> | null);

    const lastMsgRow = row.last_msg as Record<string, unknown> | null;

    return {
      id: row.id as string,
      participantAId: row.participant_a_id as string,
      participantBId: row.participant_b_id as string,
      contextPostId: (row.context_post_id as string | null) ?? undefined,
      contextPinId: (row.context_pin_id as string | null) ?? undefined,
      tradeId: (row.trade_id as string | null) ?? undefined,
      lastMessageAt: (row.last_message_at as string | null) ?? undefined,
      createdAt: row.created_at as string,
      otherParticipant: otherProfileRow
        ? {
            id: otherProfileRow.id as string,
            username: (otherProfileRow.username as string) ?? '',
            displayName: safeDisplayName(otherProfileRow.display_name),
            avatarUrl: (otherProfileRow.avatar_url as string | null) ?? undefined,
            tradingRegion: (otherProfileRow.trading_region as string | null) ?? undefined,
            internationalTradingEnabled: (otherProfileRow.international_trading_enabled as boolean) ?? false,
            openToLocalTrades: (otherProfileRow.open_to_local_trades as boolean) ?? false,
            openToPostalTrades: (otherProfileRow.open_to_postal_trades as boolean) ?? false,
            happyToTravel: (otherProfileRow.happy_to_travel as boolean) ?? false,
          }
        : undefined,
      lastMessage: lastMsgRow
        ? {
            id: lastMsgRow.id as string,
            conversationId: lastMsgRow.conversation_id as string,
            senderId: lastMsgRow.sender_id as string,
            body: conversationMessageBody(lastMsgRow),
            messageType: (lastMsgRow.message_type as ConversationMessage['messageType']) ?? 'text',
            pinIds: (lastMsgRow.pin_ids as string[] | null) ?? [],
            forTradePinIds: (lastMsgRow.for_trade_pin_ids as string[] | null) ?? [],
            photoUrls: (lastMsgRow.photo_urls as string[] | null) ?? [],
            tradeId: (lastMsgRow.trade_id as string | null) ?? undefined,
            tradeEvent: (lastMsgRow.trade_event as TradeChatEvent | null) ?? undefined,
            createdAt: lastMsgRow.created_at as string,
          }
        : undefined,
    };
  }

  async getConversations(userId: string): Promise<Conversation[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversations')
      .select('*')
      .or(`participant_a_id.eq.${userId},participant_b_id.eq.${userId}`)
      .order('last_message_at', { ascending: false, nullsFirst: false });

    if (error) throw new Error(error.message);
    const convRows = (data ?? []) as Record<string, unknown>[];
    if (convRows.length === 0) return [];

    // Collect all participant IDs we need profiles for
    const otherIds = convRows.map(r =>
      r.participant_a_id === userId ? r.participant_b_id : r.participant_a_id,
    ) as string[];

    const { data: profileData } = await this.client
      .from('profiles')
      .select('id, username, display_name, avatar_url, trading_region, international_trading_enabled')
      .in('id', otherIds);

    const profileMap = new Map<string, Record<string, unknown>>();
    ((profileData ?? []) as Record<string, unknown>[]).forEach(p => profileMap.set(p.id as string, p));

    // Fetch last message for each conversation
    const convIds = convRows.map(r => r.id as string);
    // We'll get the last message per conversation via a separate query and match by conversation_id
    const { data: msgData } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversation_messages')
      .select('*')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false });

    const lastMsgMap = new Map<string, Record<string, unknown>>();
    ((msgData ?? []) as Record<string, unknown>[]).forEach(m => {
      const cid = m.conversation_id as string;
      if (!lastMsgMap.has(cid)) lastMsgMap.set(cid, m);
    });

    // Unread = messages from the other participant newer than my last-read mark.
    const unreadMap = new Map<string, number>();
    const lastReadByConv = new Map<string, string | null>();
    convRows.forEach(r => {
      const isA = r.participant_a_id === userId;
      lastReadByConv.set(
        r.id as string,
        ((isA ? r.a_last_read_at : r.b_last_read_at) as string | null) ?? null,
      );
    });
    ((msgData ?? []) as Record<string, unknown>[]).forEach(m => {
      if (m.sender_id === userId) return;
      const cid = m.conversation_id as string;
      const lastRead = lastReadByConv.get(cid);
      if (lastRead == null || (m.created_at as string) > lastRead) {
        unreadMap.set(cid, (unreadMap.get(cid) ?? 0) + 1);
      }
    });

    return convRows.map(r => {
      const otherId = r.participant_a_id === userId ? r.participant_b_id : r.participant_a_id;
      const isA = r.participant_a_id === userId;
      const otherProfile = profileMap.get(otherId as string) ?? null;
      const enriched = {
        ...r,
        participant_a_profile: isA ? null : otherProfile,
        participant_b_profile: isA ? otherProfile : null,
        last_msg: lastMsgMap.get(r.id as string) ?? null,
      };
      const conv = this.rowToConversation(enriched, userId);
      conv.unreadCount = unreadMap.get(conv.id) ?? 0;
      return conv;
    });
  }

  async getConversationUnreadCounts(): Promise<Record<string, number>> {
    const { data, error } = await this.client.rpc('get_conversation_unread_counts');
    if (error) throw new Error(error.message);
    const map: Record<string, number> = {};
    ((data ?? []) as { conversation_id: string; unread_count: number }[]).forEach(r => {
      map[r.conversation_id] = Number(r.unread_count);
    });
    return map;
  }

  async markConversationRead(conversationId: string): Promise<void> {
    const { error } = await this.client.rpc('mark_conversation_read', {
      p_conversation_id: conversationId,
    });
    if (error) throw new Error(error.message);
  }

  async getConversation(conversationId: string, currentUserId: string): Promise<Conversation | null> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversations')
      .select('*')
      .eq('id', conversationId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return null;

    const row = data as Record<string, unknown>;
    const otherId = row.participant_a_id === currentUserId ? row.participant_b_id : row.participant_a_id;

    const { data: profileData } = await this.client
      .from('profiles')
      .select('id, username, display_name, avatar_url, trading_region, international_trading_enabled')
      .eq('id', otherId as string)
      .maybeSingle();

    const isA = row.participant_a_id === currentUserId;
    return this.rowToConversation({
      ...row,
      participant_a_profile: isA ? null : (profileData ?? null),
      participant_b_profile: isA ? (profileData ?? null) : null,
      last_msg: null,
    }, currentUserId);
  }

  /**
   * Starting a conversation reuses the most recent existing one between the
   * same two collectors (either participant order), so "Message" from a
   * post, pin or profile doesn't open a new thread each time. The opening
   * message is added to it, after a 'Re: …' line when it is about something
   * other than what the thread started with; the thread's own context
   * columns are left as they are. A thread with a block between the two is
   * not reused, and a new one is inserted as before (which RLS refuses).
   * There is no per-user hidden or archived state for conversations.
   * Nothing stops two inserts racing; a unique pair index would need a
   * migration.
   */
  async startConversation(initiatorId: string, input: StartConversationInput): Promise<Conversation> {
    // Resolve pin pinhunt_id → UUID if provided
    let contextPinUuid: string | null = null;
    if (input.contextPinId) {
      const { data: pinRow } = await this.client
        .from('pins')
        .select('id')
        .eq('pinhunt_id', input.contextPinId)
        .maybeSingle();
      if (pinRow) contextPinUuid = (pinRow as { id: string }).id;
    }

    const existing = await this.findReusableConversation(initiatorId, input.recipientId);
    if (existing) {
      const contextPostId = input.contextPostId ?? null;
      const sameContext =
        (contextPostId === null && contextPinUuid === null) ||
        ((existing.context_post_id ?? null) === contextPostId &&
          (existing.context_pin_id ?? null) === contextPinUuid);
      const label = input.contextLabel?.trim();
      const body = !sameContext && label ? `${label}\n${input.openingMessage}` : input.openingMessage;
      await this.sendConversationMessage(existing.id as string, initiatorId, body);
      return this.getConversation(existing.id as string, initiatorId) as Promise<Conversation>;
    }

    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversations')
      .insert({
        participant_a_id: initiatorId,
        participant_b_id: input.recipientId,
        context_post_id: input.contextPostId ?? null,
        context_pin_id: contextPinUuid,
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    const conv = data as Record<string, unknown>;

    // Send opening message
    await this.sendConversationMessage(conv.id as string, initiatorId, input.openingMessage);

    return this.getConversation(conv.id as string, initiatorId) as Promise<Conversation>;
  }

  /**
   * The most recent conversation between the two collectors that can take a
   * new message, or null. A failed lookup returns null so starting a chat
   * still works.
   */
  private async findReusableConversation(
    userId: string,
    otherId: string,
  ): Promise<Record<string, unknown> | null> {
    // Both go into a PostgREST filter string: only plain UUIDs.
    if (!UUID_PATTERN.test(userId) || !UUID_PATTERN.test(otherId) || userId === otherId) return null;
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversations')
      .select('*')
      .or(
        `and(participant_a_id.eq.${userId},participant_b_id.eq.${otherId}),` +
        `and(participant_a_id.eq.${otherId},participant_b_id.eq.${userId})`,
      )
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) return null;
    const row = ((data ?? []) as Record<string, unknown>[])[0];
    if (!row) return null;

    const { data: blocked, error: blockError } = await this.client.rpc(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      'conversation_has_block' as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { p_conversation_id: row.id } as any,
    );
    // Fail closed: reuse only when the check answered "no block". An error or
    // any other answer means a new conversation is inserted instead, which RLS
    // refuses when there is a block.
    if (blockError || blocked !== false) return null;
    return row;
  }

  async getConversationMessages(conversationId: string): Promise<ConversationMessage[]> {
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversation_messages')
      .select('*')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true });

    if (error) throw new Error(error.message);
    return ((data ?? []) as Record<string, unknown>[]).map(r => ({
      id: r.id as string,
      conversationId: r.conversation_id as string,
      senderId: r.sender_id as string,
      body: conversationMessageBody(r),
      messageType: (r.message_type as ConversationMessage['messageType']) ?? 'text',
      pinIds: (r.pin_ids as string[] | null) ?? [],
      forTradePinIds: (r.for_trade_pin_ids as string[] | null) ?? [],
      photoUrls: (r.photo_urls as string[] | null) ?? [],
      tradeId: (r.trade_id as string | null) ?? undefined,
      tradeEvent: (r.trade_event as TradeChatEvent | null) ?? undefined,
      createdAt: r.created_at as string,
      removedAt: (r.removed_at as string | null) ?? undefined,
    }));
  }

  async sendConversationMessage(
    conversationId: string,
    senderId: string,
    body: string,
    input: SendConversationMessageInput = {},
  ): Promise<ConversationMessage> {
    const messageType = input.messageType ?? 'text';
    const storedBody = body.trim() || (
      messageType === 'pin_share'
        ? (input.pinIds?.length === 1 ? 'Shared a pin' : `Shared ${input.pinIds?.length ?? 0} pins`)
        : messageType === 'photo'
          ? (input.photoUrls?.length === 1 ? 'Shared a photo' : `Shared ${input.photoUrls?.length ?? 0} photos`)
          : 'Message'
    );
    const { data, error } = await this.client
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .from('conversation_messages')
      .insert({
        conversation_id: conversationId,
        sender_id: senderId,
        body: storedBody,
        message_type: messageType,
        pin_ids: input.pinIds ?? [],
        for_trade_pin_ids: input.forTradePinIds ?? [],
        photo_urls: input.photoUrls ?? [],
      })
      .select()
      .single();

    if (error) throw new Error(error.message);
    const r = data as Record<string, unknown>;
    return {
      id: r.id as string,
      conversationId: r.conversation_id as string,
      senderId: r.sender_id as string,
      body: conversationMessageBody(r),
      messageType: (r.message_type as ConversationMessage['messageType']) ?? 'text',
      pinIds: (r.pin_ids as string[] | null) ?? [],
      forTradePinIds: (r.for_trade_pin_ids as string[] | null) ?? [],
      photoUrls: (r.photo_urls as string[] | null) ?? [],
      createdAt: r.created_at as string,
    };
  }

  // ── Age confirmation, admin side (migration 073, LP-9 #531) ─────────────────

  setAgeDeclined(userId: string, declined: boolean): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return ageConfirmation.setAgeDeclined(this.client as any, userId, declined);
  }

  // ── Collector prices and community prices (migration 065, #511) ──────────────

  private get priceClient(): communityPrices.CommunityPricesClient {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.client as any;
  }

  setMyPinPrice(pinId: string, currency: PriceCurrency, amount: number): Promise<void> {
    return communityPrices.setMyPinPrice(this.priceClient, pinId, currency, amount);
  }

  clearMyPinPrice(pinId: string, currency: PriceCurrency): Promise<void> {
    return communityPrices.clearMyPinPrice(this.priceClient, pinId, currency);
  }

  getMyPinPrices(pinIds: string[]): Promise<MyPinPrice[]> {
    return communityPrices.getMyPinPrices(this.priceClient, pinIds);
  }

  getCommunityPrice(pinId: string, currency: PriceCurrency): Promise<CommunityPrice | null> {
    return communityPrices.getCommunityPrice(this.priceClient, pinId, currency);
  }

  getCommunityPrices(pinIds: string[], currency: PriceCurrency): Promise<CommunityPrice[]> {
    return communityPrices.getCommunityPrices(this.priceClient, pinIds, currency);
  }

  getMyCommunityPriceSetting(): Promise<boolean> {
    return communityPrices.getMyCommunityPriceSetting(this.priceClient);
  }

  setMyCommunityPriceSetting(include: boolean): Promise<void> {
    return communityPrices.setMyCommunityPriceSetting(this.priceClient, include);
  }

  // ── Events (migration 081, #613) ─────────────────────────────────────────

  private get eventsClient(): pinEvents.EventsClient {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.client as any;
  }

  getEvents(): Promise<PinEvent[]> {
    return pinEvents.getEvents(this.eventsClient);
  }

  getAdminEvents(): Promise<PinEvent[]> {
    return pinEvents.getAdminEvents(this.eventsClient);
  }

  saveEvent(input: PinEventInput, id?: string): Promise<PinEvent> {
    return pinEvents.saveEvent(this.eventsClient, input, id);
  }

  setEventPublished(id: string, published: boolean): Promise<PinEvent> {
    return pinEvents.setEventPublished(this.eventsClient, id, published);
  }

  deleteEvent(id: string): Promise<void> {
    return pinEvents.deleteEvent(this.eventsClient, id);
  }

  // ── Where each pin lives (migration 067, #547) ───────────────────────────

  private get locationClient(): pinLocations.PinLocationsClient {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.client as any;
  }

  getMyPlaces(): Promise<CollectionPlace[]> {
    return pinLocations.getMyPlaces(this.locationClient);
  }

  createPlace(input: PlaceInput): Promise<CollectionPlace> {
    return pinLocations.createPlace(this.locationClient, input);
  }

  updatePlace(placeId: string, input: PlaceInput): Promise<CollectionPlace> {
    return pinLocations.updatePlace(this.locationClient, placeId, input);
  }

  deletePlace(placeId: string): Promise<void> {
    return pinLocations.deletePlace(this.locationClient, placeId);
  }

  getMyPinLocations(): Promise<PinLocation[]> {
    return pinLocations.getMyPinLocations(this.locationClient);
  }

  setPinLocations(pinIds: string[], input: PinLocationInput | PinLocationInput[], place?: CollectionPlace): Promise<void> {
    return pinLocations.setPinLocations(this.locationClient, pinIds, input, place);
  }

  clearPinLocations(pinIds: string[]): Promise<void> {
    return pinLocations.clearPinLocations(this.locationClient, pinIds);
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────
// Overloaded to accept either a pre-built SupabaseClient (preferred for the
// Expo app, which uses a singleton) or a url + key pair (api-server / scripts).

export function createSupabaseUserRepository(
  client: SupabaseClient,
): IUserPinRepository;
export function createSupabaseUserRepository(
  supabaseUrl: string,
  supabaseKey: string,
): IUserPinRepository;
export function createSupabaseUserRepository(
  clientOrUrl: SupabaseClient | string,
  supabaseKey?: string,
): IUserPinRepository {
  if (typeof clientOrUrl === 'string') {
    const client = createClient<Database>(clientOrUrl, supabaseKey as string);
    return new SupabaseUserPinRepository(client);
  }
  return new SupabaseUserPinRepository(clientOrUrl as SupabaseClient<Database>);
}
