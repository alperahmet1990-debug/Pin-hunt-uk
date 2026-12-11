// ─── Types ────────────────────────────────────────────────────────────────────
export type {
  // Catalogue
  AiMatchAdapter,
  AdminReviewInput,
  GetAllSubmissionsInput,
  CataloguePin,
  CataloguePinStatus,
  CreatePinInput,
  ExternalIdentifiers,
  MissingImageCounts,
  PinFilters,
  PinMatch,
  PinVerificationStatus,
  SubmitMissingPinInput,
  UpdatePinInput,
  // User collection
  AddUserPinInput,
  MarkTradePostedInput,
  ContactPreferences,
  ProblemTrade,
  PinCondition,
  ListSharing,
  Profile,
  ProfileVisibility,
  PublicProfile,
  SearchCollectorsInput,
  CreatePinSubmissionInput,
  EditionType,
  PinSubmission,
  SubmissionAiIdentification,
  SubmissionCheckAnswer,
  PinSubmissionStatus,
  UpdatePinSubmissionInput,
  Trade,
  TradeItem,
  TradeItemInput,
  TradeChatEvent,
  TradeMessage,
  TradeRating,
  TraderProfile,
  TraderRatingSummary,
  CreateTradeRatingInput,
  TradeStatus,
  UpdateProfileInput,
  UpdateUserPinInput,
  UserPin,
  UserPinStatus,
  // External marketplace listings
  CreateExternalSaleListingInput,
  ExternalSaleListing,
  ExternalSaleListingPlatform,
  ExternalSaleListingStatus,
  UpdateExternalSaleListingInput,
  // Nearby collectors (migration 007)
  NearbyCollector,
  GetNearbyCollectorsInput,
  PotentialTradePin,
  GetPotentialTradesInput,
  ForTradeInventoryItem,
  CollectorForTradePin,
  WallPhoto,
  WallPhotoDetail,
  AddWallPhotoInput,
  WallPhotoSocial,
  WallPhotoComment,
  ReportedWallContent,
  WallFeedItem,
  WallActivityItem,
  GetForTradeInventoryInput,
  // Community (migration 007_community)
  CommunityPost,
  CommunityPostType,
  Conversation,
  ConversationMessage,
  CreateCommunityPostInput,
  UpdateCommunityPostInput,
  PostComment,
  PostReport,
  PostReportSummary,
  CommentReport,
  ReportedComment,
  // Blocks and user reports (migration 050)
  UserBlock,
  UserReport,
  UserReportTarget,
  UserSuspension,
  ReportedMessageView,
  HomeMarket,
  ReportUserInput,
  StartConversationInput,
  // Duplicate detection
  DuplicateCandidate,
  DuplicateCandidateResult,
  // Contributed pin images
  ContributedPinImage,
  PinAndPopReference,
  ContributedImageStatus,
  ContributedImageReason,
  CreateContributedImageInput,
  ReviewContributedImageInput,
  // Feature flags & catalogue photo coverage
  FeatureKey,
  CatalogueImageSource,
  CatalogueImageCoverage,
  CoverageFilter,
  CoverageFacets,
  CoverageFacetKey,
  CoveragePage,
  CoveragePageQuery,
  CoverageSort,
  CoverageStats,
  CoverageSummary,
  FeatureAudience,
  FeatureFlag,
  // Access levels
  MyAccess,
  UserAccess,
} from './types';

// ─── Catalogue repository ─────────────────────────────────────────────────────
export type { PinRepository } from './repository';
export type { PinSetSummary, CatalogueBrowsePin, CatalogueBrowsePageQuery, CatalogueBrowseFacets, CatalogueBrowseFacetsQuery, CatalogueFacetCount } from './types';
export { computeCatalogueBrowseFacets, parseCatalogueBrowseFacets } from './browse-facets';
export { PinRepositoryError } from './repository';
export { homeMarketFromCountry, SUSPENSION_REASON_MAX, REMOVED_MESSAGE_BODY, MESSAGE_REMOVAL_REASON_MAX, SUBMISSION_CHECK_ANSWERS } from './types';
export { safeDisplayName } from './display-name';
export { CATALOGUE_MAKERS, catalogueMaker, makerOrFilter, matchesMaker } from './catalogue-makers';
export type { CatalogueMaker } from './catalogue-makers';
export type { PinRepositoryErrorCode } from './repository';

export {
  createSupabasePinRepository,
  idSearch,
} from './supabase-repository';
export type { SupabasePinRepositoryOptions } from './supabase-repository';

// ─── User collection repository ───────────────────────────────────────────────
export type { IUserPinRepository } from './user-repository';
export { createSupabaseUserRepository, rowToReportedMessageView } from './supabase-user-repository';

// ─── Market valuations (migration 049, read-only) ─────────────────────────────
export type {
  MarketCode,
  MarketConfidenceBand,
  MarketValuation,
  MarketValuationSource,
  MarketValuationSourceSummary,
  MarketValuationsClient,
} from './market-valuations';
export {
  getMarketValuations,
  mapMarketValuationRow,
  MARKET_VALUATION_COLUMNS,
  MARKET_VALUATION_COLUMNS_WITH_SUMMARIES,
} from './market-valuations';

// ─── Collector prices and community prices (migration 065) ─────────────────────
export type {
  CommunityPrice,
  CommunityPriceStep,
  CommunityPricesClient,
  MyPinPrice,
  PriceCurrency,
} from './community-prices';
export {
  clearMyPinPrice,
  COMMUNITY_PRICE_BATCH,
  COMMUNITY_PRICE_MIN_COLLECTORS,
  getCommunityPrice,
  getCommunityPrices,
  getMyCommunityPriceSetting,
  getMyPinPrices,
  isCommunityPricesUnavailable,
  mapCommunityPriceRow,
  mapMyPinPriceRow,
  normalisePriceAmount,
  PRICE_CURRENCIES,
  setMyCommunityPriceSetting,
  setMyPinPrice,
} from './community-prices';

// ─── Where each pin lives (migration 067, #547) ───────────────────────────────
export type {
  CollectionPlace,
  PinLocation,
  PinLocationInput,
  PinLocationsClient,
  PlaceInput,
  PlaceKind,
} from './pin-locations';
export {
  clearPinLocations,
  createPlace,
  deletePlace,
  describeLocation,
  freePockets,
  getMyPinLocations,
  getMyPlaces,
  isPinLocationsUnavailable,
  mapPlaceRow,
  MAX_LOCATION_NOTE,
  MAX_PLACE_NAME,
  normaliseLocationInput,
  normalisePlaceInput,
  PIN_LOCATION_BATCH,
  PLACE_KINDS,
  setPinLocations,
  suggestPockets,
  updatePlace,
} from './pin-locations';

// ─── Events (migration 081, #613) ─────────────────────────────────────────────
export type { EventsClient, PinEvent, PinEventInput } from './events';
export {
  DEFAULT_BADGE_LABEL,
  DEFAULT_EVENT_TYPE,
  EVENT_LIMITS,
  eventInputToRow,
  isEventsUnavailable,
  mapEventRow,
} from './events';

// ─── Age confirmation (migration 073, LP-8 #530) ──────────────────────────────
export type { AgeConfirmationClient, AgeStatus } from './age-confirmation';
export {
  confirmMyAge,
  confirmMyAgeFromSignup,
  getMyAgeStatus,
  MINIMUM_AGE,
  setAgeDeclined,
  SIGNUP_AGE_METADATA_KEY,
} from './age-confirmation';

// ─── Database types ───────────────────────────────────────────────────────────
export type { Database, Tables, TablesInsert, TablesUpdate } from './database.types';

// ─── Seed data (dev/testing convenience only) ─────────────────────────────────
export { SEED_PINS } from './seed-data';
export { isCoveragePending, matchesCoverageFilter, coverageCharacters, coveragePageLocal, coverageSummaryLocal, coverageSetTotalsLocal } from './coverage-filter';
