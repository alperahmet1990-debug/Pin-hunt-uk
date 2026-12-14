// ─── Verification / data-quality status ──────────────────────────────────────
export type PinVerificationStatus =
  | 'verified'
  | 'needs_source_verification'
  | 'community_submitted'
  | 'unverified';

// ─── Operational lifecycle status ─────────────────────────────────────────────
export type CataloguePinStatus = 'active' | 'pending_review' | 'archived';

// ─── External identifier map ─────────────────────────────────────────────────
export interface ExternalIdentifiers {
  pinpicsId?: string;
  sku?: string;
  ebayItemId?: string;
  boxlunchSku?: string;
  loungeflySku?: string;
  disneySku?: string;
  wdiNumber?: string;
  dsshId?: string;
  [key: string]: string | undefined;
}

// ─── Core catalogue type ──────────────────────────────────────────────────────
export interface CataloguePin {
  id: string;
  title: string;
  brand: string;
  collection: string;
  characters: string[];
  categories: string[];
  releaseDate?: string;
  releaseYear?: number;
  retailPriceGBP?: number;
  currency?: string;
  limitedEditionSize?: number;
  estimatedValueGBP?: number;
  description?: string;
  isNewRelease?: boolean;
  origin?: string;
  edition?: string;
  imageUrl?: string;
  backImageUrl?: string;
  externalIdentifiers: ExternalIdentifiers;
  verificationStatus?: PinVerificationStatus;
  status: CataloguePinStatus;
  isUserSubmitted: boolean;
  submittedBy?: string;
  catalogueSource?: string;
  manufacturer?: string;
  retailer?: string;
  sourceUrl?: string;
  confidenceLevel?: string;
  isSeedRecord?: boolean;
  needsReview?: boolean;
  needsFrontImage?: boolean;
  needsBackImage?: boolean;
  importBatchId?: string;
  /** Enriched character data from the master catalogue import. */
  mainCharacter?: string;
  /** Semicolon-separated list of all characters on the pin. */
  allCharacters?: string;
  characterConfidence?: string;
  characterReviewStatus?: string;
  /** Trusted-catalogue lifecycle: 'trusted' | 'active' | 'archived'. */
  catalogueStatus?: string;
  /** Whether the pin appears in normal user search. */
  isSearchable?: boolean;
  /** Normalised series/set name used for set grouping. */
  normalisedSeries?: string;
  /** Semicolon-separated search aliases from the trusted catalogue. */
  searchAliases?: string;
  /** Internal validation tier from the trusted catalogue (not user-facing). */
  validationTier?: string;
  /** Main subject for non-character pins (e.g. attraction, food). */
  mainSubject?: string;
  createdAt?: string;
  updatedAt?: string;
  catalogueUpdatedAt?: string;
}

/** A validated set/collection record from the trusted catalogue (pin_sets). */
export interface PinSetSummary {
  id: string;
  /** Normalised series key, e.g. "Disney Mystery Pins | 2026 | …". */
  normalisedSeries: string;
  /** Display set name — matches CataloguePin.collection. */
  setName: string;
  collectionName?: string;
  programme?: string;
  releaseYear?: number;
  scope?: string;
  collectionType?: string;
  /** Total pins the set will contain when complete. */
  expectedPinCount?: number;
  /** Pins released (imported) so far. */
  releasedPinCount: number;
  isComplete: boolean;
  sourceUrl?: string;
  validationStatus?: string;
}

// ─── Query types ──────────────────────────────────────────────────────────────
/** Counts of pins still missing images, for backfill progress tracking. */
export interface MissingImageCounts {
  /** Pins with needs_front_image = true */
  missingFront: number;
  /** Pins with needs_back_image = true */
  missingBack: number;
  /** Pins missing front OR back (distinct pins) */
  missingAny: number;
  /** Total pins visible to this client */
  totalPins: number;
}

export interface PinFilters {
  brand?: string | string[];
  character?: string;
  category?: string;
  collection?: string;
  edition?: string;
  isNewRelease?: boolean;
  status?: CataloguePinStatus;
  verificationStatus?: PinVerificationStatus;
  /** When true, returns only pins where needs_front_image OR needs_back_image is true. */
  needsAnyImage?: boolean;
  /** When true, returns only pins that have a catalogue photo (image_url set). */
  hasImage?: boolean;
  /**
   * By default, archived pins (catalogue_status='archived' or archived_at
   * set — e.g. retired legacy records or catalogue-filler seed batches) are
   * excluded from every listing/search query, since normal collector
   * discovery must never surface them. Direct by-ID lookups are unaffected
   * so existing collection/trade/post references keep resolving. Set this
   * to true only for tooling that genuinely needs to see archived rows
   * (e.g. admin catalogue management).
   */
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
}

// ─── Scan matching ────────────────────────────────────────────────────────────
export interface PinMatch {
  pin: CataloguePin;
  confidence: number;
  reasoning?: string;
}

export interface AiMatchAdapter {
  identifyFromCatalogue(
    imageBase64: string,
    mimeType: string,
    catalogue: CataloguePin[],
  ): Promise<Array<{ pinId: string; confidence: number; reasoning: string }>>;
}

// ─── Catalogue write inputs ───────────────────────────────────────────────────
export interface CreatePinInput {
  pinhuntId: string;
  title: string;
  brand: string;
  collection: string;
  characters?: string[];
  categories?: string[];
  releaseDate?: string;
  releaseYear?: number;
  retailPriceGBP?: number;
  currency?: string;
  limitedEditionSize?: number;
  estimatedValueGBP?: number;
  description?: string;
  isNewRelease?: boolean;
  origin?: string;
  edition?: string;
  imageUrl?: string;
  backImageUrl?: string;
  externalIdentifiers?: ExternalIdentifiers;
  verificationStatus?: PinVerificationStatus;
  /** Catalogue lifecycle status. Defaults to 'active' when omitted. */
  status?: CataloguePinStatus;
  catalogueSource?: string;
  /** The collector whose submission this pin was approved from (credit, #395). */
  submittedBy?: string;
}

export interface UpdatePinInput {
  title?: string;
  brand?: string;
  collection?: string;
  characters?: string[];
  categories?: string[];
  releaseDate?: string;
  releaseYear?: number;
  retailPriceGBP?: number;
  currency?: string;
  limitedEditionSize?: number;
  estimatedValueGBP?: number;
  description?: string;
  isNewRelease?: boolean;
  origin?: string;
  edition?: string;
  imageUrl?: string;
  backImageUrl?: string;
  externalIdentifiers?: ExternalIdentifiers;
  verificationStatus?: PinVerificationStatus;
  status?: CataloguePinStatus;
  catalogueSource?: string;
  catalogueUpdatedAt?: string;
  /** Explicitly clear the "needs front image" flag after supplying an image. */
  needsFrontImage?: boolean;
  /** Explicitly clear the "needs back image" flag after supplying an image. */
  needsBackImage?: boolean;
}

export interface SubmitMissingPinInput {
  title: string;
  brand: string;
  collection: string;
  characters?: string[];
  categories?: string[];
  edition?: string;
  origin?: string;
  description?: string;
  imageUrl?: string;
  submittedBy?: string;
  externalIdentifiers?: ExternalIdentifiers;
}

// ─── User collection types ────────────────────────────────────────────────────
export type UserPinStatus = 'owned' | 'wanted' | 'for_trade' | 'traded';
export type PinCondition = 'mint' | 'near_mint' | 'good' | 'fair' | 'poor';

export interface UserPin {
  id: string;
  userId: string;
  pinId: string;
  pinhuntId: string;
  pin?: CataloguePin;
  status: UserPinStatus;
  /** Number of copies represented by this single ownership row. */
  quantity: number;
  acquiredDate?: string;
  purchasePriceGBP?: number;
  currentValueGBP?: number;
  notes?: string;
  condition?: PinCondition;
  isFavourite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AddUserPinInput {
  pinId: string;
  status: UserPinStatus;
  quantity?: number;
  acquiredDate?: string;
  purchasePriceGBP?: number;
  notes?: string;
  condition?: PinCondition;
  isFavourite?: boolean;
}

export interface UpdateUserPinInput {
  status?: UserPinStatus;
  quantity?: number;
  acquiredDate?: string;
  purchasePriceGBP?: number;
  currentValueGBP?: number;
  notes?: string;
  condition?: PinCondition;
  isFavourite?: boolean;
}

// ─── Profile types ────────────────────────────────────────────────────────────
export type ProfileVisibility = 'public' | 'private';

export interface Profile {
  id: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
  bio?: string;
  location?: string;
  tradingRegion?: string;
  internationalTradingEnabled: boolean;
  allowTradeRequests: boolean;
  allowMessages: boolean;
  profileVisibility: ProfileVisibility;
  isAdmin: boolean;
  createdAt: string;
  updatedAt: string;
  // ── Local discovery (migration 007) ──────────────────────────────────────
  /** User's town or city (display only, not precise). */
  town?: string;
  /** User's county or region. */
  county?: string;
  /** User's country. */
  country?: string;
  /**
   * True when the user has set approximate coordinates.
   * Derived server-side — approx_lat/lng are NEVER exposed to the client.
   */
  hasLocationSet: boolean;
  /**
   * The last UK postcode the collector used for geocoding.
   * Stored for UX pre-fill only — never used for precise location.
   */
  postcode?: string;
  nearbyDiscoveryEnabled: boolean;
  preferredRadiusMiles: number;
  openToLocalTrades: boolean;
  openToPostalTrades: boolean;
  happyToTravel: boolean;
  /**
   * The collector's home market (migration 068, #560): sets their default
   * currency, market prices, events, nearby lookups and date style. Before
   * 068 is applied it is worked out from `country`.
   */
  homeMarket: HomeMarket;
}

/**
 * Which of a collector's lists have a public web page (migration 103, #147).
 * Both are off until the collector turns them on in Edit Profile.
 */
export interface ListSharing {
  iso: boolean;
  trade: boolean;
}

/** Markets a collector can call home (#560). France may follow (#411). */
export type HomeMarket = 'UK' | 'US';

/** 'US' for a United States country value, otherwise 'UK' (decision 2, 8 Nov 2026). */
export function homeMarketFromCountry(country: string | null | undefined): HomeMarket {
  const c = (country ?? '').trim().toLowerCase();
  return ['us', 'usa', 'u.s.', 'u.s.a.', 'united states', 'united states of america'].includes(c) ? 'US' : 'UK';
}

export interface UpdateProfileInput {
  username?: string;
  displayName?: string;
  avatarUrl?: string | null;
  bio?: string;
  location?: string;
  tradingRegion?: string;
  internationalTradingEnabled?: boolean;
  allowTradeRequests?: boolean;
  allowMessages?: boolean;
  profileVisibility?: ProfileVisibility;
  /** Migration 068. Saving it before 068 is applied fails with a clear error. */
  homeMarket?: HomeMarket;
  // ── Local discovery fields (migration 007) ──
  town?: string;
  county?: string;
  country?: string;
  nearbyDiscoveryEnabled?: boolean;
  preferredRadiusMiles?: number;
  openToLocalTrades?: boolean;
  openToPostalTrades?: boolean;
  happyToTravel?: boolean;
}

/** Safe public subset — returned by getPublicProfile and searchCollectors. */
export interface PublicProfile {
  id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  bio?: string;
  tradingRegion?: string;
  internationalTradingEnabled: boolean;
  /** Display-safe location string e.g. "Watford, Hertfordshire". */
  town?: string;
  county?: string;
  openToLocalTrades: boolean;
  openToPostalTrades: boolean;
  happyToTravel: boolean;
  /** Display-only official attribution for community content. */
  isAdmin?: boolean;
}

export interface SearchCollectorsInput {
  /** Searches username and display_name (case-insensitive partial match). */
  query?: string;
  tradingRegion?: string;
  limit?: number;
  offset?: number;
}

// ─── Nearby collectors ────────────────────────────────────────────────────────

/**
 * A collector returned by the get_collectors_nearby RPC.
 * Coordinates are NEVER included — only a privacy-safe distance band.
 */
export interface NearbyCollector {
  id: string;
  username: string;
  avatarUrl?: string;
  bio?: string;
  /** Display area e.g. "Watford" — entered by the user, not derived from coords. */
  town?: string;
  county?: string;
  /** Privacy-safe label e.g. "Within 10 miles". */
  distanceBand: string;
  /**
   * Numeric sort key for "Nearest" sort (1–5 mapping to the band thresholds).
   * Used ONLY for sorting — never displayed.
   */
  distanceSortKey: number;
  openToLocalTrades: boolean;
  openToPostalTrades: boolean;
  happyToTravel: boolean;
  forTradeCount: number;
  wantedCount: number;
  pinsTheyHaveIWant: number;
  pinsIHaveTheyWant: number;
  matchScore: number;
  lastActiveAt?: string;
  positiveRatings: number;
  totalRatings: number;
}

export interface GetNearbyCollectorsInput {
  viewerId: string;
  /**
   * Search radius in miles. Defaults to the viewer's preferred_radius_miles.
   * The viewer's own coordinates are read server-side; no lat/lng is passed
   * from the client.
   */
  radiusMiles: number;
}

// ─── Potential trades ─────────────────────────────────────────────────────────

/** A single pin in a potential trade match. */
export interface PotentialTradePin {
  /** 'they_have_i_want' | 'i_have_they_want' */
  direction: 'they_have_i_want' | 'i_have_they_want';
  pinId: string;
  pinhuntId: string;
  title: string;
  imageUrl?: string;
}

export interface GetPotentialTradesInput {
  viewerId: string;
  collectorId: string;
}

// ─── For-trade inventory (Find Trades) ────────────────────────────────────────

/** One collector's for-trade listing of a pin, for Find Trades opportunity calculations. */
export interface ForTradeInventoryItem {
  /** App-facing pin id (pinhunt_id). */
  pinId: string;
  title: string;
  imageUrl?: string;
  collection?: string;
  traderId: string;
  traderUsername: string;
}

/** A pin another collector has listed For Trade (UX-027, #139). */
export interface CollectorForTradePin {
  /** App-facing pin id (pinhunt_id). */
  pinId: string;
  title: string;
  imageUrl?: string;
  collection?: string;
}

/**
 * A photo on a collector's wall (migration 123): a plain picture of their
 * pinboard, Instagram-style. No pin recognition or catalogue matching.
 * `imagePath` is the object path in the private wall-photos bucket
 * (`<userId>/wall/<file>.jpg`). Show it only through a signed URL
 * (signWallPhotoUrl / useWallPhotoUrl in the app), never getPublicUrl.
 */
export interface WallPhoto {
  id: string;
  imagePath: string;
  caption?: string;
  createdAt: string;
}

/** One wall photo with its owner, for the single-photo screen. */
export interface WallPhotoDetail extends WallPhoto {
  userId: string;
  ownerUsername?: string;
  ownerAvatarUrl?: string;
}

/** Likes and comments on one wall photo (migration 124). */
export interface WallPhotoSocial {
  likeCount: number;
  /** Comments the viewer can see (blocked authors are left out). */
  commentCount: number;
  likedByMe: boolean;
}

/** A comment on a wall photo (migration 124). */
export interface WallPhotoComment {
  id: string;
  authorId: string;
  authorUsername?: string;
  authorAvatarUrl?: string;
  body: string;
  createdAt: string;
}

/** Admin review: one reported wall photo, or one reported comment on it. */
export interface ReportedWallContent {
  photoId: string;
  /** Set when the report is about a comment rather than the photo. */
  commentId?: string;
  imagePath: string;
  commentBody?: string;
  /** Who posted the reported photo or comment. */
  authorId: string;
  authorUsername?: string;
  authorAvatarUrl?: string;
  contentCreatedAt: string;
  reportCount: number;
  reasons: string[];
  latestReportAt: string;
}

/** One photo in the Community › Walls feed (migration 125). */
export interface WallFeedItem extends WallPhotoDetail, WallPhotoSocial {}

/**
 * One line of "activity on your wall" (migration 125): likes come grouped per
 * photo (the latest liker plus how many others), comments one by one.
 */
export interface WallActivityItem {
  kind: 'like' | 'comment';
  photoId: string;
  imagePath: string;
  actorId: string;
  actorUsername?: string;
  actorAvatarUrl?: string;
  /** Likes only: how many other people liked the photo too. */
  otherCount: number;
  commentId?: string;
  /** Comments only. */
  body?: string;
  createdAt: string;
  unread: boolean;
}

export interface AddWallPhotoInput {
  imagePath: string;
  caption?: string;
}

export interface GetForTradeInventoryInput {
  /** Excluded from results — the viewer's own for-trade listings never count as opportunities for themselves. */
  viewerId: string;
  /**
   * Restrict to these pins (by pinhunt_id) — used for "on your ISO" and
   * "missing from your set" lookups. Omit to scan all current for-trade
   * inventory (used for collection-based discovery).
   */
  pinIds?: string[];
  /** Only applies when `pinIds` is omitted. Defaults to 500. */
  limit?: number;
}

// ─── Trade types ──────────────────────────────────────────────────────────────

/** What another collector accepts (migration 066). False when unknown. */
export interface ContactPreferences {
  acceptsMessages: boolean;
  acceptsTradeRequests: boolean;
}

export type TradeStatus = 'pending' | 'accepted' | 'rejected' | 'completed' | 'cancelled' | 'problem';

export interface Trade {
  id: string;
  /** '' when that collector deleted their account (migration 128). */
  initiatorId: string;
  /** '' when that collector deleted their account (migration 128). */
  recipientId: string;
  /**
   * The other collector deleted their account: this is the minimal record
   * kept for 12 months (pins, dates, outcome), with nothing about them.
   */
  counterpartyDeleted?: boolean;
  status: TradeStatus;
  notes?: string;
  /** Each side's own posted and received marks (migration 057). */
  initiatorPostedAt?: string;
  recipientPostedAt?: string;
  initiatorCarrier?: string;
  recipientCarrier?: string;
  initiatorTracking?: string;
  recipientTracking?: string;
  initiatorReceivedAt?: string;
  recipientReceivedAt?: string;
  problemReportedBy?: string;
  problemReportedAt?: string;
  problemReason?: string;
  problemResolutionNote?: string;
  /** The other collector's username, in trade lists. */
  otherUsername?: string;
  /** Bumped by every change to the pins while the trade waits (migration 070). */
  itemsVersion?: number;
  items?: TradeItem[];
  messages?: TradeMessage[];
  createdAt: string;
  updatedAt: string;
}

/** An open problem report, as admins see it. */
export interface ProblemTrade {
  id: string;
  initiatorId: string;
  recipientId: string;
  initiatorUsername?: string;
  recipientUsername?: string;
  initiatorPostedAt?: string;
  recipientPostedAt?: string;
  initiatorTracking?: string;
  recipientTracking?: string;
  initiatorCarrier?: string;
  recipientCarrier?: string;
  initiatorReceivedAt?: string;
  recipientReceivedAt?: string;
  reportedBy?: string;
  reportedAt?: string;
  reason?: string;
}

export interface MarkTradePostedInput {
  carrier?: string;
  tracking?: string;
}

/**
 * One agreed pin in a trade (migration 070). 'offered' pins come from the
 * collector who proposed; 'requested' pins come from the other collector.
 * pinhuntId and title are copied when the pin is added, so they stay as
 * agreed. userPinId is the giver's collection row, when they had one.
 */
export interface TradeItem {
  id: string;
  tradeId: string;
  userPinId?: string;
  direction: 'offered' | 'requested';
  pinId?: string;
  pinhuntId?: string;
  title?: string;
  quantity: number;
  createdAt: string;
}

/** A pin to put in a trade, by PinHunt ID (trade_propose_in_chat, trade_set_items). */
export interface TradeItemInput {
  pinhuntId: string;
  direction: 'offered' | 'requested';
  quantity?: number;
}

export interface TradeMessage {
  id: string;
  tradeId: string;
  senderId: string;
  message: string;
  createdAt: string;
}

// ─── Trade rating types ───────────────────────────────────────────────────────

export interface TraderProfile extends PublicProfile {
  positiveRatings: number;
  totalRatings: number;
}

export interface TradeRating {
  id: string;
  tradeId?: string;
  raterId: string;
  rateeId: string;
  isPositive: boolean;
  comment?: string;
  createdAt: string;
}

export interface CreateTradeRatingInput {
  tradeId: string;
  isPositive: boolean;
  comment?: string;
}

export interface TraderRatingSummary {
  positive: number;
  total: number;
}

// ─── External marketplace listing types ──────────────────────────────────────
export type ExternalSaleListingPlatform = 'vinted' | 'ebay' | 'other';
export type ExternalSaleListingStatus = 'draft' | 'active' | 'sold' | 'expired' | 'removed';

export interface ExternalSaleListing {
  id: string;
  sellerId: string;
  pinId: string;
  platform: ExternalSaleListingPlatform;
  listingUrl: string;
  askingPrice?: number;
  currency?: string;
  status: ExternalSaleListingStatus;
  sellerUsername?: string;
  sellerDisplayName?: string;
  pinTitle?: string;
  pinPinhuntId?: string;
  pinImageUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateExternalSaleListingInput {
  pinPinhuntId: string;
  platform: ExternalSaleListingPlatform;
  listingUrl: string;
  askingPrice?: number;
  currency?: string;
  status?: ExternalSaleListingStatus;
}

export interface UpdateExternalSaleListingInput {
  listingUrl?: string;
  askingPrice?: number | null;
  currency?: string | null;
  status?: ExternalSaleListingStatus;
}

// ─── Pin submission types ─────────────────────────────────────────────────────

export type EditionType =
  | 'open_edition'
  | 'limited_edition'
  | 'limited_release'
  | 'mystery'
  | 'hidden_disney'
  | 'unknown';

export type PinSubmissionStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'needs_changes';

export interface PinSubmission {
  id: string;
  submittedBy: string;
  /** '' when the contributor didn't name the pin (photo-only submission, migration 047). */
  proposedName: string;
  /** '' when not given. */
  brand: string;
  seriesName?: string;
  releaseLocation?: string;
  releaseYear?: number;
  editionType: EditionType;
  editionSize?: number;
  facNumber?: string;
  sku?: string;
  characterNames?: string[];
  frontImagePath: string;
  backImagePath?: string;
  notes?: string;
  status: PinSubmissionStatus;
  reviewerNotes?: string;
  approvedPinId?: string;
  /** The PHUK-XXXXXXXX identifier of the catalogue pin created from this submission. */
  approvedPinhuntId?: string;
  /** Title of the catalogue pin this submission was credited on (set when merged/approved). */
  approvedPinTitle?: string;
  /** When the contributor confirmed the photo rights; unset on rows from older app builds. */
  rightsConfirmedAt?: string;
  /** What the AI scan suggested at submission time — hints for review, never trusted. */
  aiIdentification?: SubmissionAiIdentification;
  /** The fields exactly as first submitted (write-once, migration 047). */
  originalMetadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** AI scan output saved on a submission (pin_submissions.ai_identification). */
export interface SubmissionAiIdentification {
  /** Top catalogue matches, best first (pinId = pinhunt_id). */
  matches?: Array<{ pinId: string; confidence: number }>;
  /** Field guesses the contributor was offered, whether or not they kept them. */
  suggested?: {
    name?: string;
    brand?: string;
    setName?: string;
    characters?: string[];
  };
  /**
   * How the collector answered Add a pin's "Is it one of these?" check (#622):
   * 'none_of_these' (saw matches, said it's new), 'no_match' (the scan found
   * nothing), 'unavailable' (the check couldn't run), 'skipped' ("Continue
   * without checking"). Absent for older apps and for a photo handed over
   * from the scan screen, which had already asked.
   */
  contributorAnswer?: SubmissionCheckAnswer;
}

export const SUBMISSION_CHECK_ANSWERS = ['none_of_these', 'no_match', 'unavailable', 'skipped'] as const;
export type SubmissionCheckAnswer = (typeof SUBMISSION_CHECK_ANSWERS)[number];

/** Every pin_submissions field except the images — shared by CreatePinSubmissionInput
 *  (client uploads base64 itself) and the API server's path-based create call
 *  (server has already uploaded a Pixian-normalized image and just has a path). */
export interface PinSubmissionMetadataInput {
  /** Optional since migration 047: a photo alone is a valid submission. */
  proposedName?: string;
  brand?: string;
  seriesName?: string;
  releaseLocation?: string;
  releaseYear?: number;
  editionType?: EditionType;
  editionSize?: number;
  facNumber?: string;
  sku?: string;
  characterNames?: string[];
  notes?: string;
  status?: PinSubmissionStatus;
  /** Set when the contributor ticked the image-rights confirmation. */
  rightsConfirmed?: boolean;
  aiIdentification?: SubmissionAiIdentification;
}

export interface CreatePinSubmissionInput extends PinSubmissionMetadataInput {
  /** Base64-encoded JPEG data, as returned directly by the image picker/manipulator. */
  frontImageBase64: string;
  backImageBase64?: string;
}

// ─── Community post types ──────────────────────────────────────────────────────

export type CommunityPostType =
  | 'in_search_of'
  | 'for_trade'
  | 'for_sale'
  | 'new_pickup'
  | 'discussion';

export interface CommunityPost {
  id: string;
  authorId: string;
  postType: CommunityPostType;
  body: string;
  /** Storage paths or external URLs */
  photos: string[];
  linkedPinId?: string;
  /** Joined author profile when fetched with profile data. */
  authorProfile?: PublicProfile;
  /** Joined catalogue pin when fetched with pin data. */
  linkedPin?: Pick<CataloguePin, 'id' | 'title' | 'brand' | 'imageUrl'>;
  commentCount?: number;
  /** Unguessable slug for the public share page (served by the API). */
  publicSlug?: string;
  /** Cached generated share-card image URL. */
  shareImageUrl?: string;
  shareCount?: number;
  /** Optional asking price or trade value, free text (e.g. "£25 posted"). */
  priceText?: string;
  /** Optional "looking for" text for trade/ISO posts. */
  lookingFor?: string;
  /** Optional general location / postage info (e.g. "UK postage available"). */
  locationText?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCommunityPostInput {
  postType: CommunityPostType;
  body: string;
  photos?: string[];
  linkedPinId?: string;
  priceText?: string;
  lookingFor?: string;
  locationText?: string;
}

export interface UpdateCommunityPostInput {
  postType?: CommunityPostType;
  body?: string;
  /** Full replacement list of photo URLs. Photos removed from the previous
   *  list are deleted from storage (best-effort). */
  photos?: string[];
}

export interface PostComment {
  id: string;
  postId: string;
  authorId: string;
  body: string;
  authorProfile?: PublicProfile;
  createdAt: string;
}

export interface PostReport {
  id: string;
  postId: string;
  reporterId: string;
  reason?: string;
  createdAt: string;
}

export interface CommentReport {
  id: string;
  commentId: string;
  reporterId: string;
  reason?: string;
  createdAt: string;
}

/** A reported comment with aggregated report info, for the admin moderation queue. */
export interface ReportedComment {
  comment: PostComment;
  reportCount: number;
  latestReportAt: string;
  /** Distinct reasons supplied by reporters (deduped, may be empty). */
  reasons: string[];
}

// ─── Blocks and user reports (migration 050) ──────────────────────────────────

/** A user the current user has blocked. */
export interface UserBlock {
  blockedUserId: string;
  /** Public profile fields, when the blocked user's profile is visible. */
  username?: string;
  avatarUrl?: string;
  createdAt: string;
}

/** What a user report is about: a profile, or one message in a conversation. */
export type UserReportTarget = 'profile' | 'message';

export interface ReportUserInput {
  reportedUserId: string;
  /** Set to report one message (sent by reportedUserId) instead of the profile. */
  messageId?: string;
  reason?: string;
}

export interface UserReport {
  id: string;
  target: UserReportTarget;
  /** '' once that account is deleted (the report is kept, migration 128). */
  reporterId: string;
  /** '' once that account is deleted (the report is kept, migration 128). */
  reportedUserId: string;
  messageId?: string;
  reason?: string;
  createdAt: string;
}

/** A suspended account (migration 050): it can't post, comment, message or start trades. Admins only. */
export interface UserSuspension {
  userId: string;
  /** The admin who suspended it; absent if that admin's account was deleted. */
  suspendedBy?: string;
  reason?: string;
  createdAt: string;
}

/** Longest suspension reason the database accepts (migration 050). */
export const SUSPENSION_REASON_MAX = 500;

/** Aggregated report info per post, for the admin moderation queue. */
export interface PostReportSummary {
  postId: string;
  reportCount: number;
  latestReportAt: string;
  /** Distinct reasons supplied by reporters (deduped, may be empty). */
  reasons: string[];
}

export interface Conversation {
  id: string;
  participantAId: string;
  participantBId: string;
  contextPostId?: string;
  contextPinId?: string;
  /** Trade agreed in this conversation, when applicable. */
  tradeId?: string;
  lastMessageAt?: string;
  createdAt: string;
  /** Joined profile of the other participant (relative to current user). */
  otherParticipant?: PublicProfile;
  lastMessage?: ConversationMessage;
  /** Messages from the other participant since the current user last read this conversation. */
  unreadCount?: number;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  messageType: 'text' | 'pin_share' | 'photo';
  /** PinHunt IDs shared together in a pin-share message. */
  pinIds: string[];
  /** IDs that the sender had marked For Trade when sharing the message. */
  forTradePinIds: string[];
  photoUrls: string[];
  /**
   * Set on a line the server wrote about a trade step (migration 071), sent
   * as the collector who took the step. Clients can't send these.
   */
  tradeId?: string;
  tradeEvent?: TradeChatEvent;
  createdAt: string;
  /** Set when moderators removed the message (migration 072). The body is then REMOVED_MESSAGE_BODY. */
  removedAt?: string;
}

/** Text that replaces a message removed by moderators (migration 072). */
export const REMOVED_MESSAGE_BODY = 'Removed by PinHunt moderators';

/** Longest message-removal reason the database accepts (migration 072). */
export const MESSAGE_REMOVAL_REASON_MAX = 500;

/**
 * A reported message as a moderator sees it (migration 072, #504). Only the
 * message itself, never the conversation. Each view is recorded.
 *  - ok:      the message as sent
 *  - removed: moderators already removed it; `removal` says why
 *  - gone:    the report was dismissed, or the message no longer exists
 */
export interface ReportedMessageView {
  status: 'ok' | 'removed' | 'gone';
  message?: {
    id: string;
    senderId?: string;
    body: string;
    messageType: ConversationMessage['messageType'];
    pinIds: string[];
    forTradePinIds: string[];
    photoUrls: string[];
    createdAt: string;
    removedAt?: string;
  };
  removal?: { adminId?: string; reason?: string; createdAt: string };
}

/** The trade steps written into a chat (migration 071). */
export type TradeChatEvent =
  | 'proposed' | 'items_changed' | 'accepted' | 'declined' | 'cancelled'
  | 'posted' | 'received' | 'completed' | 'problem';

export interface SendConversationMessageInput {
  messageType?: ConversationMessage['messageType'];
  pinIds?: string[];
  forTradePinIds?: string[];
  photoUrls?: string[];
}

export interface StartConversationInput {
  recipientId: string;
  contextPostId?: string;
  contextPinId?: string;
  /** Opening message body (sent immediately after creating the conversation). */
  openingMessage: string;
  /**
   * What the message is about, e.g. 'Re: Stitch Aloha'. When the message goes
   * into an existing conversation about something else, it is put on the
   * line before the opening message so the context stays visible.
   */
  contextLabel?: string;
}

// ─── Duplicate detection ──────────────────────────────────────────────────────

/**
 * A catalogue pin that may be a duplicate of a community submission,
 * returned by findSubmissionDuplicateCandidates.
 */
export interface DuplicateCandidate {
  pinhuntId: string;
  title: string;
  brand: string;
  collection: string;
  releaseYear?: number;
  imageUrl?: string;
  /** Human-readable reason why this pin was flagged, e.g. "name + brand" or "SKU". */
  matchReason: string;
}

/** Result of findSubmissionDuplicateCandidates. */
export interface DuplicateCandidateResult {
  /** Strongest matches first, at most 10. */
  candidates: DuplicateCandidate[];
  /**
   * Checks that errored (e.g. "SKU", "name"). Non-empty means the list may
   * be incomplete — callers must say so rather than imply "no duplicates".
   */
  failedChecks: string[];
}

// ─── Admin review types ───────────────────────────────────────────────────────

export interface AdminReviewInput {
  /** New status set by the admin. */
  status: 'approved' | 'rejected' | 'needs_changes' | 'under_review';
  /** Optional note shown to the submitter. Required for rejected/needs_changes. */
  reviewerNotes?: string;
  /**
   * When approving via "Approve & Add to Catalogue", pass the pinhunt_id
   * (e.g. "PHUK-00000001") of the newly created catalogue pin. The repository
   * resolves it to the internal UUID and writes it to approved_pin_id.
   */
  approvedPinhuntId?: string;
}

export interface GetAllSubmissionsInput {
  /** Filter to one or more statuses. Omit to return all statuses. */
  statuses?: PinSubmissionStatus[];
  limit?: number;
  offset?: number;
}

// ─────────────────────────────────────────────────────────────────────────────

// ─── Contributed pin images ───────────────────────────────────────────────────
// A user-submitted photo of their own physical pin, offered to become that
// pin's public catalogue image (gated behind admin review). Distinct from
// pin_submissions (proposing a whole new pin) and from user_pin_images
// (a user's private photo of a pin already in their own collection).

export type ContributedImageStatus = 'pending' | 'approved' | 'rejected';

/** Why a contributor offered a photo (migration 039). Null on 038-era rows. */
export type ContributedImageReason = 'missing' | 'wrong_pin' | 'poor_quality' | 'other';

export interface ContributedPinImage {
  id: string;
  pinId: string;
  /** PHUK-XXXXXXXX identifier, for display in the admin review queue. */
  pinhuntId?: string;
  pinTitle?: string;
  /** The pin's current display photo, so reviewers can compare replacements. */
  pinImageUrl?: string;
  uploadedBy: string;
  /** Path within the private `pin-contributed-images` bucket (the Pixian-cleaned photo). */
  storagePath: string;
  /**
   * The photo exactly as the contributor took it, in the private, admin-only
   * `pin-contributed-raw` bucket (migration 080). Absent on older rows.
   */
  rawStoragePath?: string;
  status: ContributedImageStatus;
  /** When the contributor granted PinHunt the right to reuse this photo. */
  contributorConsentAt: string;
  proposalReason?: ContributedImageReason;
  reviewerNotes?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
}

/**
 * The Pin & Pop image for a pin (migration 042) — shown to admins only, as a
 * reference while reviewing a contributed photo. Never displayed to collectors.
 */
export interface PinAndPopReference {
  /** Pin & Pop pin id, from pins.external_identifiers.pin_and_pop. */
  externalId?: string;
  /** Pin & Pop-hosted image URL, when a reference row exists. */
  imageUrl?: string;
  /** Link to the pin on pinandpop.com, when the external id is known. */
  pageUrl?: string;
}

export interface CreateContributedImageInput {
  /** Path already uploaded to the `pin-contributed-images` bucket. */
  storagePath: string;
  /** Path already uploaded to the admin-only `pin-contributed-raw` bucket (080). */
  rawStoragePath?: string;
  /** Must be true — the repository rejects the call otherwise. */
  consentGranted: boolean;
  /** Omitted by the scan flow; set by the catalogue contribution flow. */
  proposalReason?: ContributedImageReason;
}

// ─── Feature flags & catalogue photo coverage (migration 039) ────────────────

/** Gated feature keys — one row each in `feature_flags`. */
export type FeatureKey = 'catalogue_contributions' | 'collector_board_scan';

/**
 * Where a pin's current display photo came from:
 * 'community' — an approved contributed photo;
 * 'reference' — imported (Collectible PinTrader) image;
 * null — no photo.
 */
export type CatalogueImageSource = 'community' | 'reference' | null;

/** Who a gated feature is open to (feature_flags.audience). */
export type FeatureAudience = 'admin' | 'contributor' | 'public';

export interface FeatureFlag {
  key: FeatureKey;
  audience: FeatureAudience;
  description?: string;
}

// ─── Access levels (migrations 039–040) ───────────────────────────────────────
// app creator > admin > contributor > public. Only the app creator can change
// admin/contributor rights; app creator itself is set in the SQL editor only.

export interface MyAccess {
  isAppCreator: boolean;
  isAdmin: boolean;
  isContributor: boolean;
}

/** A user row on the App Creator's "Manage people" screen. */
export interface UserAccess extends MyAccess {
  id: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
}

/**
 * A lightweight row for browsing the entire public catalogue at once
 * (Browse Entire Catalogue → multi-select add). Only the fields the browse
 * grid, search, and filters need — not a full CataloguePin.
 */
export interface CatalogueBrowsePin {
  /** PHUK-XXXXXXXX — the same id the app uses as CataloguePin.id. */
  id: string;
  title: string;
  /** Display set name — matches CataloguePin.collection. */
  setName: string;
  brand?: string;
  releaseYear?: number;
  edition?: string;
  imageUrl?: string;
  mainCharacter?: string;
  allCharacters?: string;
}

/**
 * One page request for Browse Catalogue (getCatalogueBrowsePage). Rows come
 * ordered by set, then title, then id. A typed search (query) with
 * catalogue_browse_search (migration 110) comes best match first instead:
 * the set holding the closest pin first, then the closest pins in that set,
 * then title and id. Each set's pins stay together either way.
 */
export interface CatalogueBrowsePageQuery {
  /**
   * Search words: every word must match a field. With migration 110 a word
   * also matches by known abbreviation (wdw, dlp, ...), close spelling and
   * the park, as Contribute pictures (106/107); without it, exactly (076).
   */
  query?: string;
  /** Exact set (pins.collection). */
  setName?: string;
  year?: number;
  /** Exact edition_type, e.g. "Limited Edition". */
  edition?: string;
  /** Any of these edition_type values (matches several stored spellings of one edition). */
  editions?: string[];
  /** A CATALOGUE_MAKERS key (catalogue-makers.ts), e.g. "loungefly". */
  maker?: string;
  /** true: only pins with no set; false: only pins with a set; omitted: both. */
  uncategorised?: boolean;
  offset: number;
  limit: number;
  /**
   * Also return the total number of matching pins. true counts exactly (reads
   * every matching row); 'estimated' uses the planner's estimate when the
   * total is large, which costs almost nothing (the unfiltered catalogue).
   */
  withCount?: boolean | 'estimated';
  /**
   * 'set' (default): set, then title, then id. 'newest': newest first, by
   * pinhunt_id descending (Pin & Pop pins are PHUK-(10,000,000 + their id), so
   * the latest additions come first, as in the coverage 'newest' sort).
   */
  sort?: 'set' | 'newest';
}

/**
 * Filters for getCatalogueBrowseFacets: the same as a Browse Catalogue page
 * (getCatalogueBrowsePage), without paging.
 */
export interface CatalogueBrowseFacetsQuery {
  /** Search words: every word must match a field (same rule as getCatalogueBrowsePage). */
  query?: string;
  /** Exact set (pins.collection). */
  setName?: string;
  year?: number;
  /** Any of these edition_type values (stored spellings). */
  editions?: string[];
}

/** One filter choice and how many browsable pins it has. */
export interface CatalogueFacetCount<T extends string | number = string> {
  value: T;
  count: number;
}

/**
 * The Set, Year and Edition choices that still have pins under a search and
 * filters, with pin counts. Each list ignores its own filter (the set list
 * applies the year, editions and search but not the set), so the other
 * choices in that filter stay available.
 */
export interface CatalogueBrowseFacets {
  /** Named sets (pins.collection), by name. */
  sets: CatalogueFacetCount<string>[];
  /** True when the server capped the set list. */
  setsTruncated: boolean;
  /** Release years, newest first. */
  years: CatalogueFacetCount<number>[];
  /** edition_type values as stored (several spellings can mean one edition). */
  editions: CatalogueFacetCount<string>[];
}

/** One row of get_catalogue_image_coverage() — a pin and its photo status. */
export interface CatalogueImageCoverage {
  /** PHUK-XXXXXXXX — the same id the app uses as CataloguePin.id. */
  pinhuntId: string;
  title: string;
  setName: string;
  releaseYear?: number;
  editionType?: string;
  imageUrl?: string;
  imageSource: CatalogueImageSource;
  /** Pending contributions from anyone (count only). */
  pendingCount: number;
  /** The caller's own most recent contribution status for this pin. */
  myStatus?: ContributedImageStatus;
  // From migration 048 (#396); absent on databases without it.
  origin?: string;
  mainCharacter?: string;
  /** Comma-separated, as stored on pins.all_characters. */
  allCharacters?: string;
  catalogueSource?: string;
  needsBackImage?: boolean;
  /** Which of 'release_year' | 'set' | 'characters' | 'origin' the pin lacks. */
  missingFields?: string[];
}

/** Photo-status filter on the contributor screen. */
export type CoverageFilter = 'all' | 'needs' | 'reference' | 'pending' | 'community' | 'info' | 'back';

/** Year / park / character / set narrowing on the contributor screen. */
export interface CoverageFacets {
  year?: number | null;
  origin?: string | null;
  character?: string | null;
  set?: string | null;
}

/** One page (or one id lookup) of catalogue_coverage_page (migration 077). */
export interface CoveragePageQuery extends CoverageFacets {
  /** Only these pins (pinhunt ids). */
  ids?: string[] | null;
  /** Words, or a PHUK id prefix. */
  query?: string | null;
  filter?: CoverageFilter;
  /** 'set' (default): set, title, id. 'newest': newest Pin & Pop pins first (migration 088). */
  sort?: CoverageSort;
  offset: number;
  limit: number;
}

export type CoverageSort = 'set' | 'newest';

/** One page of coverage rows. `sort` is the order actually used: 'set' while migration 088 isn't applied. */
export interface CoveragePage {
  rows: CatalogueImageCoverage[];
  total: number;
  sort?: CoverageSort;
}

export interface CoverageStats {
  total: number;
  withPhoto: number;
  community: number;
  reference: number;
  needs: number;
  pending: number;
  mine: number;
  info: number;
  back: number;
}

export type CoverageFacetKey = 'year' | 'origin' | 'character' | 'set';

export interface CoverageSummary {
  stats: CoverageStats;
  /** Choices for the requested facet, with counts; null when none was asked for. */
  facet: Array<{ value: string; count: number }> | null;
}

export interface ReviewContributedImageInput {
  action: 'approve' | 'reject';
  reviewerNotes?: string;
}

export interface UpdatePinSubmissionInput {
  proposedName?: string;
  brand?: string;
  seriesName?: string | null;
  releaseLocation?: string | null;
  releaseYear?: number | null;
  editionType?: EditionType;
  editionSize?: number | null;
  facNumber?: string | null;
  sku?: string | null;
  characterNames?: string[] | null;
  notes?: string | null;
}
