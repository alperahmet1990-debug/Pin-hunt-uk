import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  useWindowDimensions,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter, Stack } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { Button } from '@/components/ui/Button';
import { useColors } from '@/hooks/useColors';
import { useBlockedUsers } from '@/context/BlockedUsersContext';
import { withoutBlockedProfiles } from '@/utils/blockedUsers';
import { useCollection } from '@/context/CollectionContext';
import { useBoards } from '@/context/BoardsContext';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { FEATURES } from '@/constants/features';
import { useMarketplace } from '@/hooks/useMarketplace';
import { useFeature } from '@/hooks/useFeature';
import { getPinImageSource } from '@/utils/pinImage';
import { collectionStatusLine } from '@/utils/collectionStatusLine';
import { QuickAddSheet } from '@/components/QuickAddSheet';
import { Sheet } from '@/components/ui/Sheet';
import { YourPriceEditor } from '@/components/YourPriceEditor';
import { WhereItLivesRow } from '@/components/locations/WhereItLivesRow';
import { getPinLocationService } from '@/lib/pinLocationService';
import { YourPriceRow, useHasMyPrice } from '@/components/YourPriceRow';
import { ScreenContainer, Chip, MetaRow, PrimaryActionBar, SetProgressBar, CompactPinTile } from '@/components/ui';
import { PriceCard } from '@/components/PriceCard';
import { useMyPinPrice } from '@/hooks/useMyPinPrice';
import { usePriceCurrency } from '@/hooks/usePriceCurrency';
import { useSoldPrices } from '@/hooks/useSoldPrices';
import { ScreenHeader, useHeaderTopInset } from '@/components/ui/ScreenHeader';
import type { PrimaryActionBarAction } from '@/components/ui';
import { radius, spacing } from '@/constants/theme';
import { PLATFORM_CONFIG, CURRENCY_SYMBOLS } from '@/utils/marketplaceUrl';
import type { CataloguePin, ExternalSaleListing } from '@workspace/pin-repository';
import { PinImage } from '@/components/ui/PinImage';
import { pinHeroSize } from '@/utils/pinHeroSize';
import { editionTypeAddsInfo } from '@/utils/editionRow';
import { formatDate as formatMarketDate, type HomeMarket } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { pinCharacterNames } from '@/utils/pinCharacters';
import { isOnIso } from '@/utils/holding';

const SET_TILE = 78;

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function PinDetailScreen() {
  const market = useFormatMarket();
  const { id } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const screen = useWindowDimensions();
  // Capped so the title and Add to Collection fit above the fold at 320×568 (B-P2-07).
  const topInset = useHeaderTopInset();
  const { hero: heroHeight, card: imageCard } = pinHeroSize(screen.width, screen.height, topInset);
  const router = useRouter();
  const { collection, getEntry, markViewed, setIso, perCopy } = useCollection();
  const { customBoards } = useBoards();
  const { pins, repository, ensureCollections } = usePinCatalogue();

  const { repo: marketplaceRepo, userId: myUserId } = useMarketplace();
  // Photo contributions are open to whoever the 'catalogue_contributions'
  // flag allows (#919): the Add / Suggest photo links are hidden for others,
  // as on Profile, Home and Browse. Fails closed while loading.
  const { enabled: canContribute } = useFeature('catalogue_contributions');

  const cachedPin = pins.find(p => p.id === id);
  const [fetchedPin, setFetchedPin] = useState<CataloguePin | null>(null);
  const [pinLoading, setPinLoading] = useState(!cachedPin && !!repository && !!id);

  // The cached catalogue holds a subset of the full database. When the pin
  // isn't cached (e.g. reached from search), fetch it by id directly.
  useEffect(() => {
    if (cachedPin || !id || !repository) { setFetchedPin(null); return; }
    let cancelled = false;
    setPinLoading(true);
    repository.getPinById(id)
      .then(p => { if (!cancelled) setFetchedPin(p); })
      .catch(() => { if (!cancelled) setFetchedPin(null); })
      .finally(() => { if (!cancelled) setPinLoading(false); });
    return () => { cancelled = true; };
  }, [id, cachedPin, repository]);

  const pin = cachedPin ?? fetchedPin ?? undefined;
  // Set-mates and set progress need the whole set; the catalogue isn't
  // preloaded any more (#25).
  const pinSet = pin?.collection;
  // The "n/N" count and bar only render once the full set has loaded (#668);
  // one retry on failure, after which the tiles show without a count.
  const [setLoad, setSetLoad] = useState<{ name: string | undefined; state: 'pending' | 'loaded' | 'failed' }>(
    { name: undefined, state: 'pending' },
  );
  useEffect(() => {
    if (!pinSet) return;
    let cancelled = false;
    const settle = (state: 'loaded' | 'failed') => { if (!cancelled) setSetLoad({ name: pinSet, state }); };
    ensureCollections([pinSet])
      .catch(() => ensureCollections([pinSet]))
      .then(() => settle('loaded'), () => settle('failed'));
    return () => { cancelled = true; };
  }, [pinSet, ensureCollections]);
  const setCountReady = !!pinSet && setLoad.name === pinSet && setLoad.state === 'loaded';
  const entry = pin ? getEntry(pin.id) : undefined;
  const hasMyPrice = useHasMyPrice(pin?.id);
  // The collector's own value for the price card's personal row (valuation UI).
  const myPrices = useMyPinPrice(pin?.id);
  const [shownCurrency] = usePriceCurrency();
  // One sold-price state for the sold card and the VALUE card's "Check price" (#706).
  const sold = useSoldPrices(pin?.id ?? null);
  const [manageSheetPin, setManageSheetPin] = useState<CataloguePin | null>(null);
  // "Your price" (CV-03, #514), opened from the value card.
  const [priceSheetOpen, setPriceSheetOpen] = useState(false);
  const [marketplaceListings, setMarketplaceListings] = useState<ExternalSaleListing[]>([]);
  const [traderCount, setTraderCount] = useState(0);
  const { blockedIds } = useBlockedUsers();
  const [activeImage, setActiveImage] = useState(0);
  const [marketplaceExpanded, setMarketplaceExpanded] = useState(false);
  const [sourceDisplayName, setSourceDisplayName] = useState<string | null>(null);

  useEffect(() => {
    if (pin) markViewed(pin.id);
  }, [pin?.id]);

  // Selling is not in V1 (#1178): no For Sale lookup while the flag is off.
  useEffect(() => {
    if (!FEATURES.marketplaceListings || !pin || !marketplaceRepo) return;
    marketplaceRepo.getExternalListingsForPin(pin.id)
      .then(setMarketplaceListings)
      .catch(() => { /* non-fatal */ });
  }, [pin?.id, marketplaceRepo]);

  useEffect(() => {
    if (!pin || !marketplaceRepo) return;
    marketplaceRepo.getUsersWithPinForTrade(pin.id)
      // Same list as the Traders screen: collectors I blocked aren't counted (#17),
      // and neither am I: my own For Trade copy isn't "another collector".
      .then(traders => setTraderCount(withoutBlockedProfiles(traders, blockedIds).filter(t => t.id !== myUserId).length))
      .catch(() => {});
  }, [pin?.id, marketplaceRepo, blockedIds, myUserId]);

  // Subtle catalogue-data attribution — resolved from the pin's actual
  // provenance (catalogueSource), never hard-coded. Stays null (no line
  // shown) for pins with no registered source.
  useEffect(() => {
    setSourceDisplayName(null);
    if (!pin?.catalogueSource || !repository) return;
    // Licence wording comes from catalogue_sources.attribution_text (Pin & Pop requires it verbatim).
    repository.getCatalogueSourceAttribution(pin.catalogueSource)
      .then(setSourceDisplayName)
      .catch(() => setSourceDisplayName(null));
  }, [pin?.catalogueSource, repository]);

  // Credit for the pin's catalogue photo (authorised sellers, migration 092).
  const [photoCredit, setPhotoCredit] = useState<string | null>(null);
  useEffect(() => {
    setPhotoCredit(null);
    if (!pin?.imageUrl || !repository?.getPhotoCredit) return;
    let cancelled = false;
    repository.getPhotoCredit(pin.imageUrl)
      .then(c => { if (!cancelled) setPhotoCredit(c); })
      .catch(() => { if (!cancelled) setPhotoCredit(null); });
    return () => { cancelled = true; };
  }, [pin?.imageUrl, repository]);

  // Boards that already contain this pin — custom boards only. Auto-suggested
  // "boards" (one per owned collection) aren't boards the collector created,
  // so counting them here would contradict the Add to Collection sheet, which
  // only ever shows/toggles customBoards.
  const pinId = pin?.id;
  const pinBoardIds = useMemo(
    () => new Set(customBoards.filter(b => pinId && b.pinIds.includes(pinId)).map(b => b.id)),
    [customBoards, pinId],
  );

  if (!pin) {
    return (
      <ScreenContainer edges={{ top: false, bottom: true }}>
        <Stack.Screen options={{ headerShown: false }} />
        <ScreenHeader />
        <View style={styles.notFound}>
          {pinLoading ? (
            <ActivityIndicator testID="pin-loading" color={colors.homeCoral} />
          ) : (
            <>
              <Text style={[styles.notFoundText, { color: colors.homeInk }]}>Pin not found.</Text>
              {/* Opened from a link there may be nothing to go back to: go Home, like the header's back. */}
              <Button variant="text" label="Go Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
            </>
          )}
        </View>
      </ScreenContainer>
    );
  }

  const currentStatus = entry?.status ?? 'none';
  // Pins in the collection or For Trade can be priced (#511).
  const canPrice = currentStatus === 'owned' || currentStatus === 'for_trade';
  // Personal row: only for a pin the collector holds, in the currency shown, exact.
  const myPrice = canPrice && myPrices.status === 'ready' ? myPrices.priceIn(shownCurrency) : null;
  const personal = myPrice ? { amount: myPrice.amount, currency: myPrice.currency, source: 'own' as const } : null;
  const quantity = entry?.quantity ?? 1;
  // Owned and For Trade are mutually exclusive in the current data model (one
  // status + one quantity per pin); For Trade copies still count as owned.
  const statusLine = collectionStatusLine(currentStatus, quantity, !!entry?.iso);
  // "Be the first" only makes sense to someone who has the pin to offer.
  const tradersMeta = traderCount > 0
    ? `${traderCount} collector${traderCount !== 1 ? 's' : ''} offering this for trade`
    : currentStatus === 'for_trade' ? 'Only yours so far'
    : canPrice ? 'No traders yet — be the first'
    : 'No one is offering this yet';

  // Pins in the same collection, excluding current
  const setmates = pins.filter(p => p.collection === pin.collection && p.id !== pin.id);
  const setTotal = pin.collection ? setmates.length + 1 : 0;
  const setOwnedCount =
    setmates.filter(p => ['owned', 'for_trade'].includes(collection[p.id]?.status ?? '')).length +
    (currentStatus === 'owned' || currentStatus === 'for_trade' ? 1 : 0);

  const images = [getPinImageSource(pin), ...(pin.backImageUrl ? [{ uri: pin.backImageUrl }] : [])];

  const openManageSheet = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setManageSheetPin(pin);
  };

  // Based on Your Collection lands here first ("this looks interesting"), so
  // the two obvious next steps are surfaced directly: add it to the ISO list,
  // or go find a trade for it. An owned pin can stay on the ISO too, while
  // hunting an upgrade (Owned + ISO, #1098); a pin with For Trade copies
  // can't, so the action is hidden for it.
  const onIso = isOnIso(entry);
  // Owned + ISO only once the server stores it (perCopy); before that, as before.
  const canToggleIso = perCopy ? currentStatus !== 'for_trade' : currentStatus === 'none' || currentStatus === 'wanted';
  const isoLabel = onIso ? 'On your ISO' : currentStatus === 'owned' ? 'Want another' : 'Add to ISO';
  const primaryActions: PrimaryActionBarAction[] = [
    ...(canToggleIso ? [{
      key: 'iso',
      label: isoLabel,
      icon: 'bookmark' as const,
      variant: 'secondary' as const,
      onPress: () => setIso(pin.id, !onIso),
    }] : []),
    {
      key: 'trades',
      label: 'Find a Trade',
      icon: 'compass',
      variant: 'primary',
      onPress: () => router.push({ pathname: '/traders/[pinId]', params: { pinId: pin.id } }),
    },
  ];


  const manageIcon: React.ComponentProps<typeof Feather>['name'] =
    currentStatus === 'none' ? 'plus'
      : currentStatus === 'owned' ? 'check-circle'
      : currentStatus === 'for_trade' ? 'repeat'
      : 'bookmark';
  const manageTone =
    currentStatus === 'owned' ? colors.owned
      : currentStatus === 'for_trade' ? colors.forTrade
      : currentStatus === 'wanted' ? colors.wanted
      : colors.homeCoral;

  return (
    <ScreenContainer edges={{ top: false, bottom: false }}>
      <Stack.Screen options={{ headerShown: false }} />

      <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>
        {/* ── 1. Image-dominant hero ── */}
        <LinearGradient
          colors={[colors.homeCoralDeep, colors.homeCoral, colors.homeSand]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.hero, { height: heroHeight, paddingTop: topInset }]}
        >
          <ScreenHeader
            overlay
            right={pin.limitedEditionSize != null && pin.limitedEditionSize > 0 ? (
              <Chip variant="solid" tone="sand" size="sm" icon="star" label={`LE ${pin.limitedEditionSize.toLocaleString()}`} />
            ) : undefined}
          />

          {images.length > 1 ? (
            <>
              <ScrollView
                horizontal
                pagingEnabled
                showsHorizontalScrollIndicator={false}
                onMomentumScrollEnd={e => setActiveImage(Math.round(e.nativeEvent.contentOffset.x / imageCard))}
                style={{ width: imageCard, flexGrow: 0 }}
              >
                {images.map((src, i) => (
                  <View key={i} style={[styles.imagePage, { width: imageCard, height: imageCard }]}>
                    <PinImage source={src} accessibilityLabel={`${pin.title}, photo ${i + 1} of ${images.length}`} style={[styles.image, { shadowColor: colors.homeShadow }]} contentFit="contain" />
                  </View>
                ))}
              </ScrollView>
              <View style={styles.dots}>
                {images.map((_, i) => (
                  <View
                    key={i}
                    style={[styles.dot, { backgroundColor: i === activeImage ? colors.homeSurface : colors.homeSurface + '60' }]}
                  />
                ))}
              </View>
            </>
          ) : (
            <PinImage
              source={images[0]}
              accessibilityLabel={pin.title}
              style={[styles.image, { width: imageCard, height: imageCard, shadowColor: colors.homeShadow }]}
              contentFit="contain"
            />
          )}
        </LinearGradient>

        <View style={styles.content}>
          {/* The main photo's credit; hidden while another photo is showing. */}
          {!!photoCredit && activeImage === 0 && (
            <Text testID="photo-credit" style={[styles.photoCredit, { color: colors.homeMuted }]} numberOfLines={1}>
              Photo: {photoCredit}
            </Text>
          )}
          {/* #383: a pin with a photo can be offered a better one. */}
          {!!pin.imageUrl && canContribute && (
            <TouchableOpacity
              testID="suggest-photo-link"
              onPress={() => router.push({ pathname: '/contribute-image/[pinId]', params: { pinId: pin.id, from: 'replace' } })}
              accessibilityRole="button"
              accessibilityLabel="Suggest a better photo"
              hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }}
              style={styles.suggestPhoto}
            >
              <Feather name="camera" size={13} color={colors.homeCoral} />
              <Text style={[styles.suggestPhotoText, { color: colors.homeCoral, textDecorationColor: colors.homeCoral }]}>
                Suggest a better photo
              </Text>
            </TouchableOpacity>
          )}

          {/* ── 2. Title / series ── */}
          <View style={styles.titleBlock}>
            <View style={styles.titleRow}>
              <Text style={[styles.title, { color: colors.homeInk }]}>{pin.title}</Text>
              {pin.catalogueStatus === 'trusted' && (
                <Feather name="check-circle" size={15} color={colors.owned} style={styles.verifiedIcon} />
              )}
            </View>
            {(pin.collection || pin.brand) && (
              <Text style={[styles.subtitle, { color: colors.homeMuted }]}>{pin.collection || pin.brand}</Text>
            )}
          </View>

          {/* UX-066 (#308), #919: no catalogue photo yet; invite one from people who can contribute. */}
          {!pin.imageUrl && canContribute && (
            <View
              testID="add-photo-card"
              style={[styles.addPhotoCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={[styles.addPhotoTitle, { color: colors.homeInk }]}>No photo yet</Text>
                <Text style={[styles.addPhotoBody, { color: colors.homeMuted }]}>Have this pin? Add a photo for everyone.</Text>
              </View>
              <Button
                label="Add a photo"
                icon="camera"
                size="compact"
                fullWidth={false}
                onPress={() => router.push({ pathname: '/contribute-image/[pinId]', params: { pinId: pin.id } })}
              />
            </View>
          )}

          {pin.isSeedRecord && (
            <View style={[styles.seedBanner, { backgroundColor: colors.homeWarmSurface, borderColor: colors.homeWarmLine }]}>
              <Feather name="alert-circle" size={13} color={colors.homeSandInk} />
              <Text style={[styles.seedBannerText, { color: colors.homeSandInk }]}>
                Community verification needed — details may be incomplete
              </Text>
            </View>
          )}

          {pin.description ? (
            <Text style={[styles.description, { color: colors.homeMuted }]}>{pin.description}</Text>
          ) : null}

          {/* ── 3. Collection management ── */}
          <View style={styles.collectionSection}>
            <Button
              label={currentStatus === 'none' ? 'Add to Collection' : 'Manage Collection'}
              variant={currentStatus === 'none' ? 'primary' : 'secondary'}
              icon={manageIcon}
              iconColor={currentStatus === 'none' ? undefined : manageTone}
              trailingIcon="chevron-right"
              align="start"
              onPress={openManageSheet}
              style={currentStatus === 'none' ? [styles.manageShadow, { shadowColor: colors.homeShadow }] : undefined}
            />

            {(statusLine || pinBoardIds.size > 0) && (
              <View style={styles.collectionHints}>
                {statusLine && (
                  <View style={styles.statusLine}>
                    <Feather name={manageIcon} size={14} color={manageTone} />
                    <Text style={[styles.statusLineLabel, { color: colors.homeInk }]}>{statusLine}</Text>
                  </View>
                )}
                {pinBoardIds.size > 0 && (
                  <Text style={[styles.boardHint, { color: colors.homeMuted }]}>
                    {statusLine ? '· ' : ''}In {pinBoardIds.size} board{pinBoardIds.size !== 1 ? 's' : ''}
                  </Text>
                )}
              </View>
            )}
          </View>

          {/* ── 4. Details ── */}
          <View style={[styles.detailsCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <Text style={[styles.detailsHeading, { color: colors.homeMuted }]}>DETAILS</Text>
            <View>
              {pinCharacterNames(pin).length > 0 && <MetaRow label="Characters" value={pinCharacterNames(pin).join(', ')} />}
              {pin.origin ? <MetaRow label="Release Location" value={pin.origin} /> : null}
              {/* Hidden when it only repeats Edition Size ("Open Edition" twice, "LE 2500" and "2,500"). */}
              {editionTypeAddsInfo(pin.edition, pin.limitedEditionSize) ? <MetaRow label="Edition Type" value={pin.edition!} /> : null}
              {pin.releaseDate ? <MetaRow label="Release Date" value={formatDate(pin.releaseDate, market)} /> : pin.releaseYear ? <MetaRow label="Release Year" value={String(pin.releaseYear)} /> : null}
              {pin.retailPriceGBP != null ? <MetaRow label="Retail Price" value={`£${pin.retailPriceGBP.toFixed(2)}`} /> : null}
              {pin.externalIdentifiers?.pinpicsId ? <MetaRow label="Pinpics ID" value={pin.externalIdentifiers.pinpicsId} /> : null}
              {pin.externalIdentifiers?.sku ? <MetaRow label="SKU / Ref" value={pin.externalIdentifiers.sku} /> : null}
              <MetaRow
                label="Edition Size"
                value={pin.limitedEditionSize ? pin.limitedEditionSize.toLocaleString() : 'Open Edition'}
                last
              />
            </View>
          </View>

          {/* Where it lives (#547): only for pins you have. */}
          {canPrice && getPinLocationService() && <WhereItLivesRow pinId={pin.id} />}

          {/* ── 5. Value ── */}
          {/* Sold by country, then asking range, then community (#913). */}
          <PriceCard
            pinId={pin.id}
            catalogueEstimateGBP={pin.estimatedValueGBP ?? null}
            canPrice={canPrice}
            onAddPrice={hasMyPrice ? undefined : () => setPriceSheetOpen(true)}
            yourPrice={canPrice && !personal ? <YourPriceRow pinId={pin.id} onEdit={() => setPriceSheetOpen(true)} /> : null}
            sold={sold}
            personal={personal}
            onEditPersonal={personal ? () => setPriceSheetOpen(true) : undefined}
          />

          {/* ── 6. Trading content — can I find another collector for this pin? ── */}
          <View>
            <Text style={[styles.sectionLabel, { color: colors.homeMuted }]}>TRADING</Text>
            <View style={[styles.tradingCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
              <TouchableOpacity
                onPress={() => router.push({ pathname: '/traders/[pinId]', params: { pinId: pin.id } })}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={`Other collectors: ${tradersMeta}`}
                style={FEATURES.marketplaceListings ? [styles.tradingRow, { borderBottomColor: colors.homeLine }] : styles.tradingRowLast}
              >
                <View style={[styles.tradingIcon, { backgroundColor: colors.forTrade + '20' }]}>
                  <Feather name="repeat" size={15} color={colors.forTrade} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.tradingLabel, { color: colors.homeInk }]}>Other Collectors</Text>
                  <Text style={[styles.tradingMeta, { color: colors.homeMuted }]}>
                    {tradersMeta}
                  </Text>
                </View>
                <Feather name="chevron-right" size={15} color={colors.homeMuted} />
              </TouchableOpacity>

              {FEATURES.marketplaceListings && (
                <>
                <TouchableOpacity
                  onPress={() => setMarketplaceExpanded(e => !e)}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: marketplaceExpanded }}
                  style={styles.tradingRowLast}
                >
                  <View style={[styles.tradingIcon, { backgroundColor: colors.homeCoral + '20' }]}>
                    <Feather name="tag" size={15} color={colors.homeCoral} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.tradingLabel, { color: colors.homeInk }]}>For Sale</Text>
                    <Text style={[styles.tradingMeta, { color: colors.homeMuted }]}>
                      {marketplaceListings.length > 0 ? `${marketplaceListings.length} active listing${marketplaceListings.length !== 1 ? 's' : ''}` : 'No listings yet'}
                    </Text>
                  </View>
                  <Feather name={marketplaceExpanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.homeMuted} />
                </TouchableOpacity>

                {marketplaceExpanded && (
                  <View style={[styles.marketplacePanel, { borderTopColor: colors.homeLine }]}>
                    <View style={[styles.mktWarning, { backgroundColor: colors.homeWarmSurface }]}>
                      <Feather name="shield" size={12} color={colors.homeSandInk} />
                      <Text style={[styles.mktWarningText, { color: colors.homeSandInk }]}>
                        Complete payment only through the marketplace&apos;s official checkout.
                      </Text>
                    </View>

                    {marketplaceListings.map(listing => {
                      const pcfg = PLATFORM_CONFIG[listing.platform];
                      const currSym = CURRENCY_SYMBOLS[(listing.currency as keyof typeof CURRENCY_SYMBOLS)] ?? listing.currency ?? '';
                      return (
                        <View key={listing.id} style={[styles.mktRow, { borderColor: colors.homeLine }]}>
                          <View style={[styles.mktPlatformBadge, { backgroundColor: pcfg.color + '18' }]}>
                            <Feather name={pcfg.icon as keyof typeof Feather.glyphMap} size={12} color={pcfg.color} />
                            <Text style={[styles.mktPlatformLabel, { color: pcfg.color }]}>{pcfg.label}</Text>
                          </View>
                          <View style={styles.mktMeta}>
                            {listing.sellerUsername && <Text style={[styles.mktSeller, { color: colors.homeMuted }]}>@{listing.sellerUsername}</Text>}
                            {listing.askingPrice != null && <Text style={[styles.mktPrice, { color: colors.homeInk }]}>{currSym}{listing.askingPrice.toFixed(2)}</Text>}
                          </View>
                          <Button
                            variant="text"
                            label="View"
                            trailingIcon="external-link"
                            accessibilityLabel={`View listing${listing.sellerUsername ? ` by @${listing.sellerUsername}` : ''}`}
                            onPress={() => Linking.openURL(listing.listingUrl)}
                          />
                        </View>
                      );
                    })}

                    {currentStatus === 'for_trade' && (
                      <Button
                        variant="text"
                        icon="plus"
                        label={marketplaceListings.length > 0 ? 'Add your listing' : 'List this pin for sale'}
                        onPress={() => router.push({ pathname: '/sell/[pinId]', params: { pinId: pin.id } })}
                        style={styles.mktAddRow}
                      />
                    )}
                  </View>
                )}
                </>
              )}
            </View>
          </View>

          {/* ── 7. Set / collection progress + other pins — ONE combined section ── */}
          {setTotal > 1 && (
            <View>
              <Text style={[styles.sectionLabel, { color: colors.homeMuted }]}>MORE FROM THIS SET</Text>
              <View style={[styles.setCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <View style={styles.setHeadRow}>
                  <Text numberOfLines={1} style={[styles.setName, { color: colors.homeInk }]}>{pin.collection}</Text>
                  {setCountReady && (
                    <Text style={[styles.setCount, { color: colors.homeCoralDeep }]}>{setOwnedCount}/{setTotal}</Text>
                  )}
                </View>
                {setCountReady && (
                  <SetProgressBar
                    progress={setOwnedCount / setTotal}
                    trackColor={colors.homeLine}
                    fillColor={colors.homeCoral}
                  />
                )}
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.setTiles}>
                  {setmates.slice(0, 12).map(p => (
                    <CompactPinTile
                      key={p.id}
                      pin={p}
                      size={SET_TILE}
                      owned={['owned', 'for_trade'].includes(collection[p.id]?.status ?? '')}
                      onPress={() => router.push({ pathname: '/pin/[id]', params: { id: p.id } })}
                    />
                  ))}
                </ScrollView>
                <Button
                  variant="text"
                  label={`See all ${setTotal}`}
                  trailingIcon="chevron-right"
                  fullWidth
                  onPress={() => router.push({ pathname: '/set/[collection]', params: { collection: pin.collection } })}
                  style={styles.seeAllRow}
                />
              </View>
            </View>
          )}

          {/* Where the page's content comes from. With catalogue data from one
              source (Pin & Pop, licence text verbatim) and a photo credited to
              someone else, both are named here so the data credit isn't read
              as covering the photo. */}
          {sourceDisplayName && (
            <View testID="pin-sources" style={styles.sources}>
              <Text testID="source-attribution" style={[styles.attributionLine, { color: colors.homeMuted }]}>
                {sourceDisplayName}
              </Text>
              {!!photoCredit && (
                <Text testID="source-photo-credit" style={[styles.attributionLine, { color: colors.homeMuted }]}>
                  Photo: {photoCredit}
                </Text>
              )}
            </View>
          )}
        </View>
      </ScrollView>

      <PrimaryActionBar actions={primaryActions} />

      <QuickAddSheet pin={manageSheetPin} onClose={() => setManageSheetPin(null)} />
      {canPrice && (
        <Sheet visible={priceSheetOpen} onClose={() => setPriceSheetOpen(false)} title="Your price">
          {/* Mounted only while open, so each opening starts fresh. */}
          {priceSheetOpen && <YourPriceEditor pinId={pin.id} showHeading={false} />}
        </Sheet>
      )}
    </ScreenContainer>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(dateStr: string, market: HomeMarket) {
  return formatMarketDate(dateStr, 'long', { market });
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  suggestPhoto: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, alignSelf: 'center', minHeight: 28 },
  suggestPhotoText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', textDecorationLine: 'underline' },
  notFound: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  notFoundText: { fontSize: 16, fontFamily: 'Inter_500Medium' },
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: spacing.xxxl },
  // Hero
  hero: { width: '100%', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  addPhotoCard: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderRadius: radius.md, padding: spacing.md },
  addPhotoTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  addPhotoBody: { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', marginTop: 2 },
  imagePage: { alignItems: 'center', justifyContent: 'center' },
  image: {
    borderRadius: radius.xl,
    shadowOpacity: 0.2,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 5,
  },
  dots: { flexDirection: 'row', gap: 6, marginTop: spacing.md },
  dot: { width: 6, height: 6, borderRadius: 3 },
  // Content
  content: { padding: spacing.lg, gap: spacing.lg },
  titleBlock: { gap: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 24, lineHeight: 29, fontFamily: 'Inter_700Bold', letterSpacing: -0.5, flexShrink: 1 },
  verifiedIcon: { marginTop: 2 },
  subtitle: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  seedBanner: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 7 },
  seedBannerText: { fontSize: 12, fontFamily: 'Inter_500Medium', flex: 1, lineHeight: 17 },
  description: { fontSize: 13.5, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  // Collection management
  collectionSection: { gap: spacing.sm },
  manageShadow: { shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 3 },
  collectionHints: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  statusLineLabel: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  boardHint: { fontSize: 11.5, fontFamily: 'Inter_500Medium' },
  // Section label
  sectionLabel: { fontSize: 10.5, fontFamily: 'Inter_700Bold', letterSpacing: 1, marginBottom: spacing.sm },
  // Details (always visible)
  detailsCard: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md },
  detailsHeading: { fontSize: 10.5, fontFamily: 'Inter_700Bold', letterSpacing: 1, marginBottom: 2 },
  // Trading
  tradingCard: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  tradingRow: { flexDirection: 'row', alignItems: 'center', padding: spacing.md, gap: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  tradingRowLast: { flexDirection: 'row', alignItems: 'center', padding: spacing.md, gap: spacing.md },
  tradingIcon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  tradingLabel: { fontSize: 13.5, fontFamily: 'Inter_600SemiBold' },
  tradingMeta: { fontSize: 11.5, fontFamily: 'Inter_400Regular', marginTop: 2 },
  marketplacePanel: { borderTopWidth: StyleSheet.hairlineWidth, padding: spacing.md, gap: spacing.sm },
  mktWarning: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8 },
  mktWarningText: { flex: 1, fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 15 },
  mktRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radius.sm, padding: spacing.sm },
  mktPlatformBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 4, borderRadius: 6 },
  mktPlatformLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  mktMeta: { flex: 1, gap: 2 },
  mktSeller: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  mktPrice: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  mktAddRow: { alignSelf: 'flex-start', marginLeft: -spacing.sm },
  // Set section
  setCard: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md },
  setHeadRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm, gap: spacing.sm },
  setName: { flex: 1, fontSize: 14, fontFamily: 'Inter_700Bold' },
  setCount: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  setTiles: { gap: spacing.md, paddingTop: spacing.md, paddingRight: spacing.xs },
  seeAllRow: { marginTop: spacing.xs },
  photoCredit: { fontSize: 11, fontFamily: 'Inter_500Medium', textAlign: 'center', marginBottom: -spacing.xs },
  sources: { marginTop: -spacing.sm, gap: 2 },
  attributionLine: { fontSize: 11, fontFamily: 'Inter_400Regular', textAlign: 'center' },
});
