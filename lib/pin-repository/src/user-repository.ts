import type { CommunityPrice, MyPinPrice, PriceCurrency } from './community-prices';
import type { CollectionPlace, PinLocation, PinLocationInput, PlaceInput } from './pin-locations';
import type { PinEvent, PinEventInput } from './events';
import type {
  AddUserPinInput,
  ListSharing,
  MarkTradePostedInput,
  ProblemTrade,
  AdminReviewInput,
  CommunityPost,
  Conversation,
  ConversationMessage,
  CreateCommunityPostInput,
  UpdateCommunityPostInput,
  CreateExternalSaleListingInput,
  CreatePinSubmissionInput,
  DuplicateCandidate,
  DuplicateCandidateResult,
  EditionType,
  ExternalSaleListing,
  GetAllSubmissionsInput,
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
  GetNearbyCollectorsInput,
  GetPotentialTradesInput,
  NearbyCollector,
  PinSubmission,
  PinSubmissionMetadataInput,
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
  CoverageFacets,
  CoverageFacetKey,
  CoverageSummary,
  ContributedPinImage,
  CreateContributedImageInput,
  FeatureAudience,
  FeatureFlag,
  FeatureKey,
  MyAccess,
  UserAccess,
  ReviewContributedImageInput,
  PinAndPopReference,
  PotentialTradePin,
  StartConversationInput,
  SendConversationMessageInput,
  TraderProfile,
  TradeRating,
  TraderRatingSummary,
  CreateTradeRatingInput,
  Profile,
  PublicProfile,
  SearchCollectorsInput,
  ContactPreferences,
  Trade,
  TradeItem,
  TradeItemInput,
  TradeMessage,
  UpdateExternalSaleListingInput,
  UpdatePinSubmissionInput,
  UpdateProfileInput,
  UpdateUserPinInput,
  UserPin,
} from './types';

/**
 * IUserPinRepository — user collection and profile operations.
 *
 * All user data is strictly isolated from catalogue data.
 * Catalogue imports can never overwrite collection status, notes, or photos.
 *
 * Methods that mutate data require an authenticated Supabase session; the
 * underlying client enforces this via RLS — no server-side auth checks are
 * duplicated here.
 */
export interface IUserPinRepository {
  // ── Profile ──────────────────────────────────────────────────────────────

  /** Fetch a user's own profile (full data including private fields). */
  getProfile(userId: string): Promise<Profile | null>;

  /** Alias for getProfile — semantic clarity for "my own" profile. */
  getMyProfile(userId: string): Promise<Profile | null>;

  /**
   * Upsert the calling user's own profile.
   * Creates the row if it doesn't exist (handles pre-trigger accounts).
   * Cannot change is_admin.
   */
  updateProfile(userId: string, input: UpdateProfileInput): Promise<Profile>;

  /** Alias for updateProfile. */
  updateMyProfile(userId: string, input: UpdateProfileInput): Promise<Profile>;

  /**
   * The collector's public list page settings (migration 103, #147).
   * Null when the setting isn't available yet (migration not applied).
   */
  getListSharing?(userId: string): Promise<ListSharing | null>;

  /** Turns the public ISO and/or For Trade page on or off for the collector. */
  setListSharing?(userId: string, sharing: Partial<ListSharing>): Promise<void>;

  /**
   * Fetch a public profile by username (case-insensitive).
   * Returns null if profile is private or username doesn't exist.
   */
  getPublicProfile(username: string): Promise<PublicProfile | null>;

  /**
   * Search public collector profiles by username, display name, or
   * trading region. Only public profiles with a username are returned.
   */
  searchCollectors(input: SearchCollectorsInput): Promise<PublicProfile[]>;

  /**
   * Check whether a username is available (case-insensitive).
   * Pass excludeUserId to allow the current user's own username through.
   */
  checkUsernameAvailable(username: string, excludeUserId?: string): Promise<boolean>;

  // ── Collection ───────────────────────────────────────────────────────────

  /**
   * Return all collection entries for a user, sorted newest-first.
   * Includes joined catalogue data (pin title, brand, imageUrl, etc.).
   */
  getUserCollection(userId: string): Promise<UserPin[]>;

  /**
   * Add a pin to a user's collection.
   * `input.pinId` should be the pinhunt_id (e.g. "PHUK-00000001").
   * Throws CONFLICT if the user already has this pin in their collection.
   */
  addPinToCollection(userId: string, input: AddUserPinInput): Promise<UserPin>;

  /**
   * Update a collection entry (status, condition, notes, etc.).
   * `userPinId` is the user_pins.id UUID.
   */
  updateUserPin(userPinId: string, input: UpdateUserPinInput): Promise<UserPin>;

  /**
   * Remove a pin from a user's collection.
   * Fails if the pin is referenced in an active trade.
   */
  removeUserPin(userPinId: string): Promise<void>;

  /** Set IDs the user has explicitly chosen to track. */
  getTrackedSetIds(userId: string): Promise<string[]>;

  /** Begin tracking an official catalogue set. */
  trackSet(userId: string, setId: string): Promise<void>;

  /** Stop tracking an official catalogue set. */
  untrackSet(userId: string, setId: string): Promise<void>;

  // ── Trades ───────────────────────────────────────────────────────────────

  /** All trades where the user is initiator or recipient, newest first, with the other collector's username. */
  getUserTrades(userId: string): Promise<Trade[]>;

  /** Read-only: one collector's username (null if unreadable), for naming the other side of a trade. */
  getProfileUsername(userId: string): Promise<string | null>;

  /** Fetch a single trade with items and messages. */
  getTrade(tradeId: string): Promise<Trade | null>;

  /** Propose a trade to another collector. */
  proposeTrade(recipientId: string, notes?: string): Promise<Trade>;

  /**
   * Propose to the other person in a chat and link it, in one step, with the
   * pins being swapped (migration 070: at least one, at most 12 each way).
   */
  proposeTradeInChat(conversationId: string, items: TradeItemInput[], notes?: string): Promise<Trade>;

  /** Either side, while pending: replace the pins in the trade. */
  setTradeItems(tradeId: string, items: TradeItemInput[]): Promise<Trade>;

  /**
   * The agreed pins of several trades, by trade id. Participants read their
   * own trades; admins read any (migration 070), for problem reviews.
   */
  getTradeItems(tradeIds: string[]): Promise<Record<string, TradeItem[]>>;

  /**
   * How many of the caller's trades wait on them: answering a proposal,
   * posting their pins, or confirming receipt (migration 071).
   */
  getTradesWaitingCount(): Promise<number>;

  /** The chat linked to a trade, if the caller is in one. */
  getConversationIdForTrade(tradeId: string): Promise<string | null>;

  /**
   * Whether another collector accepts new chats and new trade proposals
   * (their Allow Messages and Allow Trade Requests settings, migration 066).
   */
  getContactPreferences(userId: string): Promise<ContactPreferences>;

  /**
   * Recipient only, while pending, and only once the trade has pins. Pass the
   * itemsVersion that was shown, so a change made meanwhile is refused.
   */
  acceptTrade(tradeId: string, itemsVersion?: number): Promise<Trade>;

  /** Recipient only, while pending. */
  declineTrade(tradeId: string): Promise<Trade>;

  /** Initiator while pending; either side once accepted, until someone has posted. */
  cancelTrade(tradeId: string): Promise<Trade>;

  /** Marks the caller's own pins as posted. Calling again updates the tracking details. */
  markTradePosted(tradeId: string, input?: MarkTradePostedInput): Promise<Trade>;

  /** Marks the other side's pins as received. The trade completes when both sides have. */
  markTradeReceived(tradeId: string): Promise<Trade>;

  /** Either side, once pins have been posted. Both collectors can read the reason. */
  reportTradeProblem(tradeId: string, reason: string): Promise<Trade>;

  /** Admins: open problem reports, oldest first. */
  getProblemTrades(): Promise<ProblemTrade[]>;

  /** Admins: close a report on someone else's trade. */
  resolveTradeProblem(tradeId: string, outcome: 'completed' | 'cancelled', note?: string): Promise<void>;

  /** Send a message in a trade thread. */
  sendTradeMessage(tradeId: string, senderId: string, message: string): Promise<TradeMessage>;

  // ── External marketplace listings ─────────────────────────────────────────

  /**
   * Create a new external marketplace listing.
   * `input.pinPinhuntId` is the pinhunt_id (e.g. "PHUK-00000001"); the
   * repository resolves it to the internal UUID.
   */
  createExternalSaleListing(sellerId: string, input: CreateExternalSaleListingInput): Promise<ExternalSaleListing>;

  /** Update an existing listing (URL, price, status). Only the owner may call this. */
  updateExternalSaleListing(listingId: string, input: UpdateExternalSaleListingInput): Promise<ExternalSaleListing>;

  /** Permanently delete a listing. Only the owner may call this. */
  removeExternalSaleListing(listingId: string): Promise<void>;

  /**
   * Return active listings for a pin visible to the public:
   * - status = 'active'
   * - seller has a public profile with a username
   * - pin is verified
   * `pinPinhuntId` is the pinhunt_id (e.g. "PHUK-00000001").
   * Includes joined seller username/display name for display.
   */
  getExternalListingsForPin(pinPinhuntId: string): Promise<ExternalSaleListing[]>;

  /**
   * Return all listings for a seller (all statuses).
   * Includes joined pin title/pinhunt_id/image for display.
   */
  getSellerExternalListings(sellerId: string): Promise<ExternalSaleListing[]>;

  /** Convenience: set a listing's status to 'sold'. */
  markExternalListingSold(listingId: string): Promise<ExternalSaleListing>;

  // ── Pin submissions (catalogue contributions) ─────────────────────────────

  /**
   * Create a new pin submission.
   * Uploads front (and optionally back) images to Supabase Storage,
   * then inserts the submission row. `userId` must equal `auth.uid()`.
   * Defaults status to 'draft'.
   */
  createPinSubmission(userId: string, input: CreatePinSubmissionInput): Promise<PinSubmission>;

  /**
   * Create a pin submission row directly from an already-uploaded storage
   * path, skipping the upload step createPinSubmission performs internally.
   * Used by the API server after running the front photo through Pixian
   * normalization — the server uploads it itself (service-role key) and
   * just needs the row created with the resulting path.
   */
  createPinSubmissionFromPaths(
    userId: string,
    input: PinSubmissionMetadataInput,
    submissionId: string,
    frontImagePath: string,
    backImagePath: string | null,
  ): Promise<PinSubmission>;

  /**
   * Update metadata fields on a draft or needs-changes submission.
   * Does not change images or status.
   */
  updatePinSubmission(submissionId: string, input: UpdatePinSubmissionInput): Promise<PinSubmission>;

  /**
   * Upload (or replace) the front image on an existing submission.
   * Uploads to Supabase Storage and updates `front_image_path`.
   * `base64` is base64-encoded JPEG data (as returned by the image
   * picker/manipulator) — not a local file URI.
   */
  uploadSubmissionFrontImage(submissionId: string, base64: string): Promise<PinSubmission>;

  /**
   * Upload (or replace) the back image on an existing submission.
   * Uploads to Supabase Storage and updates `back_image_path`.
   * `base64` is base64-encoded JPEG data (as returned by the image
   * picker/manipulator) — not a local file URI.
   */
  uploadSubmissionBackImage(submissionId: string, base64: string): Promise<PinSubmission>;

  /**
   * Change a draft submission's status to 'submitted', making it
   * available for moderator review.
   */
  submitPinForReview(submissionId: string): Promise<PinSubmission>;

  /** Return all submissions for the authenticated user, newest first. */
  getMyPinSubmissions(userId: string): Promise<PinSubmission[]>;

  /** Return a single submission. Returns null if not found or not owned. */
  getPinSubmission(submissionId: string): Promise<PinSubmission | null>;

  /**
   * Delete a draft submission and remove its images from Supabase Storage.
   * Only draft submissions can be deleted.
   */
  deleteDraftSubmission(submissionId: string): Promise<void>;

  /**
   * Return a signed URL (1 hour TTL) for a private submission image.
   * `storagePath` is the value stored in `front_image_path` / `back_image_path`.
   */
  getSubmissionImageUrl(storagePath: string): Promise<string>;

  // ── Admin-only submission operations ──────────────────────────────────────

  /**
   * Return all submissions across all users (admin only — enforced by RLS).
   * Optionally filter by one or more statuses.
   */
  getAllPinSubmissions(input?: GetAllSubmissionsInput): Promise<PinSubmission[]>;

  /**
   * Approve, reject, mark under review, or request changes on a submission.
   * Admin only — enforced by RLS.
   */
  reviewPinSubmission(submissionId: string, input: AdminReviewInput): Promise<PinSubmission>;

  /**
   * Search the catalogue for pins that may already represent the same pin
   * as the given submission. Matches on title+brand similarity, FAC number,
   * and SKU. Returns up to 10 candidates with a human-readable match reason.
   * Admin only.
   */
  findSubmissionDuplicateCandidates(submissionId: string): Promise<DuplicateCandidateResult>;

  // ── Contributed pin images (scan → canonical display image) ───────────────
  // Distinct from pin submissions (a whole new pin) and from user_pin_images
  // (a user's private photo of a pin in their own collection). A contributed
  // image offers to become the CATALOGUE's public display image for a pin
  // that doesn't have one yet — gated on consent and admin review.

  /**
   * Record a pending image contribution. `input.storagePath` must already
   * point at an uploaded object in the `pin-contributed-images` bucket —
   * this method only writes the DB row, since the upload itself needs
   * platform-specific compression the repository package doesn't depend on.
   * Throws if `input.consentGranted` is not `true`.
   */
  createContributedImage(
    userId: string,
    pinId: string,
    input: CreateContributedImageInput,
  ): Promise<ContributedPinImage>;

  /** Return all of the authenticated user's own contributed images, any status. */
  getMyContributedImages(userId: string): Promise<ContributedPinImage[]>;

  /** Admin only: all pending contributed images awaiting review, oldest first. */
  getPendingContributedImages(): Promise<ContributedPinImage[]>;

  /** Admin only: a single contributed image by id, with its pin's pinhunt_id/title joined. */
  getContributedImage(imageId: string): Promise<ContributedPinImage | null>;

  /**
   * Admin only: record a reject decision (status + reviewer_notes only).
   * Approval additionally requires promoting the image into the public
   * `pin-catalogue` bucket and writing `pins.image_url` — that cross-bucket
   * step needs the Storage API with a service-role key, so it happens in
   * the API server, which calls this method for the DB bookkeeping half.
   * Only a still-pending row is changed; otherwise it throws
   * PinRepositoryError('CONFLICT') and changes nothing (#916).
   */
  markContributedImageReviewed(
    imageId: string,
    reviewedBy: string,
    input: ReviewContributedImageInput,
  ): Promise<ContributedPinImage>;

  /**
   * Admin only: Pin & Pop reference images/ids for the given pins (DB UUIDs),
   * keyed by pin id. Pins with neither an image nor an id are omitted.
   */
  getPinAndPopReferences(pinIds: string[]): Promise<Record<string, PinAndPopReference>>;

  /** Return a signed URL (1 hour TTL) for a private contributed image. */
  getContributedImageUrl(storagePath: string): Promise<string>;

  /**
   * Signed URL (1 hour TTL) for a contribution's raw original in the
   * admin-only `pin-contributed-raw` bucket (migration 080). Needs a
   * service-role or admin client; admin routes only.
   */
  getContributedRawImageUrl(rawStoragePath: string): Promise<string>;

  /**
   * True when the user already has a pending contribution for this pin
   * (pinhunt_id). Used to stop duplicate submissions.
   */
  hasPendingContributedImage(userId: string, pinId: string): Promise<boolean>;

  // ── Feature flags & catalogue photo coverage (migration 039) ──────────────

  /**
   * Whether the signed-in caller may see a gated feature, per its
   * feature_flags audience. Fails closed — false on any error, including
   * migration 039 not being applied yet.
   */
  canAccessFeature(key: FeatureKey): Promise<boolean>;

  /**
   * Photo status for every Collectible PinTrader catalogue pin. Empty unless
   * the caller can access 'catalogue_contributions'.
   */
  getCatalogueImageCoverage(): Promise<CatalogueImageCoverage[]>;

  /**
   * One filtered page of coverage rows, or the rows for given pins (`ids`),
   * with the total that match (migration 077; falls back to filtering
   * getCatalogueImageCoverage on the device without it). Empty unless the
   * caller can access 'catalogue_contributions'. `sort: 'newest'` needs
   * migration 088; without it the page comes back in set order and says so
   * (`sort: 'set'`).
   */
  getCatalogueCoveragePage(q: CoveragePageQuery): Promise<CoveragePage>;

  /** Counts for the contributor screen under these facets, plus one facet's choices. */
  getCatalogueCoverageSummary(facets: CoverageFacets, ownedIds: string[], facet?: CoverageFacetKey | null): Promise<CoverageSummary>;

  /** Pins and pins-with-photo for whole sets (ignores filters). */
  getCatalogueCoverageSetTotals(sets: string[]): Promise<Record<string, { total: number; withPhoto: number }>>;

  /** All feature flags and their current audience. */
  getFeatureFlags(): Promise<FeatureFlag[]>;

  /** App creator only (enforced by RLS): change who a feature is open to. */
  setFeatureAudience(key: FeatureKey, audience: FeatureAudience): Promise<void>;

  // ── Access levels (migration 040) ─────────────────────────────────────────

  /** The caller's own access levels. All false on error / migration missing. */
  getMyAccess(): Promise<MyAccess>;

  /**
   * App creator only: search users by username/display name. An empty query
   * returns everyone who currently has elevated access.
   */
  listUserAccess(query: string): Promise<UserAccess[]>;

  /** App creator only: set a user's admin/contributor rights (audited). */
  setUserAccess(userId: string, access: { isAdmin: boolean; isContributor: boolean }): Promise<void>;

  // ── Trade ratings & for-trade discovery ───────────────────────────────────

  /**
   * Return all users who have the given pin (internal UUID) marked as for_trade,
   * enriched with their positive/total rating counts.
   */
  getUsersWithPinForTrade(pinId: string): Promise<TraderProfile[]>;

  /** Aggregate positive/total ratings received by a user. */
  getTraderRating(userId: string): Promise<TraderRatingSummary>;

  /** Submit a positive or negative rating for a trader after a trade. */
  createTradeRating(input: CreateTradeRatingInput): Promise<TradeRating>;

  /** Whether the collector has already rated this trade (one rating each, migration 006/058). */
  hasRatedTrade(tradeId: string, raterId: string): Promise<boolean>;

  // ── Nearby collectors (migration 007) ────────────────────────────────────

  /**
   * Return collectors near the viewer who have opted in to discovery.
   * The viewer's own coordinates are looked up server-side via the
   * get_collectors_nearby RPC — no lat/lng is passed from the client.
   * Distance is returned as a privacy-safe band label only.
   */
  getNearbyCollectors(input: GetNearbyCollectorsInput): Promise<NearbyCollector[]>;

  /**
   * Return pins that each side has that the other wants,
   * to surface a potential trade match.
   */
  getPotentialTrades(input: GetPotentialTradesInput): Promise<PotentialTradePin[]>;

  /**
   * Return current for-trade listings, optionally restricted to a set of pins
   * (by pinhunt_id). Powers Find Trades' "on your ISO", "missing from your
   * set" and collection-based discovery calculations — one shared query
   * instead of a bespoke RPC per section.
   */
  getForTradeInventory(input: GetForTradeInventoryInput): Promise<ForTradeInventoryItem[]>;

  /**
   * Every pin a collector has listed For Trade, for their profile (UX-027).
   * Public profiles only (same rule as getPublicProfile); empty for a
   * private or unknown profile. Never returns ISO (wanted) or owned pins.
   */
  getCollectorForTradePins(username: string): Promise<CollectorForTradePin[]>;

  // ── Profile wall (migration 119) ───────────────────────────────────────────

  /** The signed-in collector's own wall photos, newest first. */
  getMyWall(userId: string, options?: { before?: string; limit?: number }): Promise<WallPhoto[]>;

  /**
   * Another collector's wall photos, newest first. Same visibility rule as
   * getCollectorForTradePins: empty for a private, blocked, suspended or
   * unknown profile. `before` pages by createdAt.
   */
  getCollectorWall(username: string, options?: { before?: string; limit?: number }): Promise<WallPhoto[]>;

  /** One wall photo with its owner, or null when missing or not visible. */
  getWallPhoto(id: string): Promise<WallPhotoDetail | null>;

  /** Add a photo (already uploaded to the caller's wall folder) to the wall. */
  addWallPhoto(userId: string, input: AddWallPhotoInput): Promise<WallPhoto>;

  /** Remove a wall photo (owner, or an admin). Returns the removed image path. */
  deleteWallPhoto(id: string): Promise<string | null>;

  // ── Wall likes, comments and reports (migration 120) ───────────────────────

  /** Like/comment counts and whether I liked it; null when not visible or 120 is missing. */
  getWallPhotoSocial(photoId: string): Promise<WallPhotoSocial | null>;

  /** Like or unlike a photo; returns the new counts. */
  setWallPhotoLike(photoId: string, liked: boolean): Promise<WallPhotoSocial>;

  /** Comments on a photo, oldest first. Authors with a block either way are left out. */
  getWallPhotoComments(photoId: string): Promise<WallPhotoComment[]>;

  /** Add a comment (trimmed, 1–500 characters). */
  addWallPhotoComment(photoId: string, body: string): Promise<WallPhotoComment>;

  /** Delete a comment: its author, the photo's owner, or an admin. */
  deleteWallPhotoComment(commentId: string): Promise<void>;

  /** Report a photo (no commentId) or one of its comments. Repeat reports are ignored. */
  reportWallContent(input: { photoId: string; commentId?: string; reason?: string }): Promise<void>;

  /** Admins: open wall reports, grouped per photo or comment, newest first. */
  getReportedWallContent(): Promise<ReportedWallContent[]>;

  /** Admins: clear the reports on a photo (no commentId) or one comment. */
  dismissWallReports(input: { photoId: string; commentId?: string }): Promise<void>;

  // ── Walls feed and wall activity (migration 121) ───────────────────────────

  /** Newest wall photos from everyone the viewer may see, with like/comment counts. Empty before 121. */
  getWallsFeed(options?: { before?: string; limit?: number }): Promise<WallFeedItem[]>;

  /** Likes and comments on the viewer's own wall photos, newest first. Empty before 121. */
  getWallActivity(): Promise<WallActivityItem[]>;

  /** How many wall activity lines are new since the viewer last looked. 0 before 121. */
  getWallActivityUnreadCount(): Promise<number>;

  /** Marks all wall activity as seen. */
  markWallActivitySeen(): Promise<void>;

  // ── Community posts ────────────────────────────────────────────────────────

  /** Return community posts, newest first. Optional filter by post type. */
  getCommunityFeed(options?: { postType?: string; limit?: number; offset?: number }): Promise<CommunityPost[]>;

  /** Return a single post with author profile and linked pin. */
  getCommunityPost(postId: string): Promise<CommunityPost | null>;

  /** Create a community post as the given author. */
  createCommunityPost(authorId: string, input: CreateCommunityPostInput): Promise<CommunityPost>;

  /** Update own post's body, type, and/or photos (RLS enforced on server). */
  updateCommunityPost(postId: string, input: UpdateCommunityPostInput): Promise<CommunityPost>;

  /** Delete own post (RLS enforced on server). */
  deleteCommunityPost(postId: string): Promise<void>;

  // ── Post comments ──────────────────────────────────────────────────────────

  /** Return all comments for a post, oldest first. */
  getPostComments(postId: string): Promise<PostComment[]>;

  /** Add a comment to a post. */
  createPostComment(postId: string, authorId: string, body: string): Promise<PostComment>;

  /** Delete own comment (RLS enforced on server). */
  deletePostComment(commentId: string): Promise<void>;

  // ── Post reports (moderation) ──────────────────────────────────────────────

  /**
   * Report a post as the given user. Idempotent per (post, reporter):
   * reporting the same post twice resolves without creating a duplicate.
   */
  reportCommunityPost(postId: string, reporterId: string, reason?: string): Promise<PostReport>;

  /** Whether the given user has already reported the post. */
  hasReportedPost(postId: string, reporterId: string): Promise<boolean>;

  /**
   * Aggregated report summaries for the admin moderation queue,
   * most-recently-reported first. Admin RLS applies.
   */
  getPostReportSummaries(): Promise<PostReportSummary[]>;

  /**
   * Dismiss all reports for a post (admin action after review).
   * Admin delete RLS applies.
   */
  dismissPostReports(postId: string): Promise<void>;

  /**
   * Report a comment as the given user. Idempotent per (comment, reporter):
   * reporting the same comment twice resolves without creating a duplicate.
   */
  reportPostComment(commentId: string, reporterId: string, reason?: string): Promise<CommentReport>;

  /** IDs (within the given set) of comments the user has already reported. */
  getMyReportedCommentIds(commentIds: string[], reporterId: string): Promise<string[]>;

  /**
   * Reported comments (with comment body, author, and aggregated report info)
   * for the admin moderation queue, most-recently-reported first. Admin RLS applies.
   */
  getReportedComments(): Promise<ReportedComment[]>;

  // ── Blocks and user reports (migration 050) ────────────────────────────────

  /**
   * Block another user as blockerId (must be the signed-in user; RLS enforced).
   * Idempotent: blocking someone already blocked resolves without error.
   * While a block exists in either direction, neither user can start a
   * conversation or trade with the other or send them a message.
   */
  blockUser(blockerId: string, blockedUserId: string): Promise<void>;

  /** Remove the signed-in user's block on blockedUserId. No-op if none exists. */
  unblockUser(blockerId: string, blockedUserId: string): Promise<void>;

  /** Users blockerId has blocked, most recent first. Only own blocks are readable. */
  getBlockedUsers(blockerId: string): Promise<UserBlock[]>;

  /**
   * Report a profile, or one message the reported user sent in a conversation
   * the reporter takes part in. Idempotent per (reporter, profile) and
   * (reporter, message): repeating a report resolves to the existing one.
   */
  reportUser(reporterId: string, input: ReportUserInput): Promise<UserReport>;

  /**
   * User and message reports, most recent first. Admins see all of them; any
   * other user sees only the reports they filed (RLS).
   */
  getUserReports(): Promise<UserReport[]>;

  /** Dismiss (delete) a user report. Admin RLS applies. */
  dismissUserReport(reportId: string): Promise<void>;

  /**
   * Admins only (migration 072, #504): the message a still-open report is
   * about, and nothing else from the conversation. Each call is recorded.
   * Throws when the caller isn't an admin, the report is about a profile, or
   * the migration isn't applied. Removing a message goes through the API
   * server (POST /api/admin/messages/:id/remove), not this repository.
   */
  getReportedMessage(reportId: string): Promise<ReportedMessageView>;

  // ── Account suspensions (migration 050, #503) ──────────────────────────────
  // Admins only (RLS). A suspended account can't post, comment, message or
  // start a trade. Rules: no one suspends themselves; only the App Creator
  // suspends an admin; the App Creator can't be suspended in the app; an
  // admin can't lift their own suspension.

  /** Current suspensions, newest first. */
  getSuspensions(): Promise<UserSuspension[]>;

  /** Suspend an account. Already suspended is not an error. Reason: up to 500 characters. */
  suspendUser(adminId: string, userId: string, reason?: string): Promise<void>;

  /** Lift a suspension. Throws when it isn't allowed or there is none. */
  liftSuspension(userId: string): Promise<void>;

  /**
   * Admins only (migration 073, LP-9 #531): mark an account as under 18, or
   * undo it. Same limits as suspensions. The suspension itself is separate.
   */
  setAgeDeclined(userId: string, declined: boolean): Promise<void>;

  // ── Conversations / DMs ────────────────────────────────────────────────────

  /** Return all conversations for userId, sorted by most recent message. */
  getConversations(userId: string): Promise<Conversation[]>;

  /** Mark a conversation as read for the current user (updates their last-read timestamp). */
  markConversationRead(conversationId: string): Promise<void>;
  /** Lightweight per-conversation unread counts for the current user (badge polling). */
  getConversationUnreadCounts(): Promise<Record<string, number>>;

  /** Return a single conversation with messages and other participant profile. */
  getConversation(conversationId: string, currentUserId: string): Promise<Conversation | null>;

  /**
   * Start a conversation with a recipient and send the opening message.
   * Returns the new conversation.
   */
  startConversation(initiatorId: string, input: StartConversationInput): Promise<Conversation>;

  /** Return all messages in a conversation, oldest first. */
  getConversationMessages(conversationId: string): Promise<ConversationMessage[]>;

  /** Send a message in an existing conversation. */
  sendConversationMessage(conversationId: string, senderId: string, body: string, input?: SendConversationMessageInput): Promise<ConversationMessage>;

  // ── Collector prices and community prices (migration 065, #511) ───────────
  // Until 065 is applied these throw a PinRepositoryError that
  // isCommunityPricesUnavailable() recognises; screens hide the feature.

  /** Set the caller's price for a pin they own or have For Trade. */
  setMyPinPrice(pinId: string, currency: PriceCurrency, amount: number): Promise<void>;

  /** Remove the caller's price for a pin in one currency. */
  clearMyPinPrice(pinId: string, currency: PriceCurrency): Promise<void>;

  /** The caller's own prices for these pins (app pin ids), in every currency. */
  getMyPinPrices(pinIds: string[]): Promise<MyPinPrice[]>;

  /** Community price for one pin, or null when nobody has priced it in this currency. */
  getCommunityPrice(pinId: string, currency: PriceCurrency): Promise<CommunityPrice | null>;

  /** Community prices for many pins in one currency; unpriced pins are absent. */
  getCommunityPrices(pinIds: string[], currency: PriceCurrency): Promise<CommunityPrice[]>;

  /** "Include my prices in community prices" (on by default). */
  getMyCommunityPriceSetting(): Promise<boolean>;
  setMyCommunityPriceSetting(include: boolean): Promise<void>;

  // ── Where each pin lives (migration 067, #547) ─────────────────────────
  // Owner only. Until 067 is applied these throw a PinRepositoryError that
  // isPinLocationsUnavailable() recognises; screens hide the feature.

  /** The caller's places (trade books, frames, lanyards, boxes), in order. */
  getMyPlaces(): Promise<CollectionPlace[]>;
  createPlace(input: PlaceInput): Promise<CollectionPlace>;
  updatePlace(placeId: string, input: PlaceInput): Promise<CollectionPlace>;
  /** Deleting a place unplaces its pins. */
  deletePlace(placeId: string): Promise<void>;

  /** Every location the caller has saved (app pin ids). */
  getMyPinLocations(): Promise<PinLocation[]>;
  /** Put pins (app pin ids) in a place: one input for all, or one per pin. */
  setPinLocations(pinIds: string[], input: PinLocationInput | PinLocationInput[], place?: CollectionPlace): Promise<void>;
  /** Forget where pins live; they stay in the collection. */
  clearPinLocations(pinIds: string[]): Promise<void>;

  // ── Events (migration 081, #613) ───────────────────────────────────────
  // Anyone reads published events; admins read drafts and write (RLS). Until
  // 081 is applied these throw a PinRepositoryError that isEventsUnavailable()
  // recognises.

  /** Published events that haven't ended, soonest first. */
  getEvents(): Promise<PinEvent[]>;
  /** Admins: every event, drafts and past ones included. */
  getAdminEvents(): Promise<PinEvent[]>;
  /** Admins: add an event (no id) or save changes to one. */
  saveEvent(input: PinEventInput, id?: string): Promise<PinEvent>;
  /** Admins: publish or unpublish. */
  setEventPublished(id: string, published: boolean): Promise<PinEvent>;
  /** Admins: delete an event. */
  deleteEvent(id: string): Promise<void>;
}
