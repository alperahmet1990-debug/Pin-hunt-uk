import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { Button } from '@/components/ui/Button';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { useCollection } from '@/context/CollectionContext';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { identifyPin, recordScanOutcome, type IdentifyOptions, type ImageInsights, type ScanTiming } from '@/utils/identifyPin';
import { prepareScanPhoto, type ScanPhoto } from '@/utils/scanPhoto';
import {
  RETAKE_TIPS,
  RETAKE_TIPS_KEY,
  RETAKE_TIPS_LIMIT,
  recoveryQuery,
  sharedCandidateCharacters, sharedCandidateSet,
} from '@/utils/scanRecovery';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CataloguePin } from '@workspace/pin-repository';
import { QuickAddSheet } from '@/components/QuickAddSheet';
import { ScanResult } from '@/components/scan/ScanResult';
import { ScanCamera, type ScanCameraPhoto } from '@/components/scan/ScanCamera';
import { ScanProgress } from '@/components/scan/ScanProgress';
import { IDLE_VIEWFINDER_MAX, idleViewfinderHeight } from '@/components/scan/scanLayout';
import { useMyAccess } from '@/hooks/useMyAccess';
import { useFeature } from '@/hooks/useFeature';
import { useAiPhotoConsent } from '@/hooks/useAiPhotoConsent';
import { ErrorState } from '@/components/ui/ErrorState';
import { resolveScanMatches } from '@/utils/resolveScanMatches';
import { toUserError, type UserError } from '@/utils/userError';
import { tabScreenBottomPad } from '@/utils/tabBarSpace';
import { setScanPhotoForContribution } from '@/utils/scanPhotoHandoff';
import { setScanPick } from '@/utils/scanPickHandoff';

/** Live camera on the Find tab (UX-009, #117); web keeps the photo picker. */
const LIVE_CAMERA = Platform.OS !== 'web';

// ─── Types ───────────────────────────────────────────────────────────────────

type ScanState = 'idle' | 'captured' | 'identifying' | 'results';

interface CapturedImage {
  uri: string;
  base64: string;
  mimeType: string;
}

interface Match {
  pin: CataloguePin;
  confidence: number;
  reasoning: string;
}

// ─── Corner marker ────────────────────────────────────────────────────────────

function CornerMarker({ corner, color }: { corner: 'tl' | 'tr' | 'bl' | 'br'; color: string }) {
  const isRight = corner === 'tr' || corner === 'br';
  const isBottom = corner === 'bl' || corner === 'br';
  return (
    <View
      style={[
        styles.corner,
        { borderColor: color },
        isRight ? styles.cornerRight : styles.cornerLeft,
        isBottom ? styles.cornerBottom : styles.cornerTop,
      ]}
    />
  );
}

// ─── Recovery option row ─────────────────────────────────────────────────────

function RecoveryOption({ icon, label, detail, onPress, colors }: {
  icon: React.ComponentProps<typeof Feather>['name'];
  label: string;
  detail?: string;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      style={[styles.recoveryOption, { borderTopColor: colors.homeLine }]}
    >
      <Feather name={icon} size={18} color={colors.homeCoral} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.recoveryLabel, { color: colors.homeInk }]}>{label}</Text>
        {detail ? (
          <Text style={[styles.recoveryDetail, { color: colors.homeMuted }]} numberOfLines={1}>{detail}</Text>
        ) : null}
      </View>
      <Feather name="chevron-right" size={16} color={colors.homeMuted} />
    </TouchableOpacity>
  );
}

// ─── Main screen ─────────────────────────────────────────────────────────────

export default function ScanScreen() {
  return <ScanView />;
}

/**
 * The scanner. `pick` (app/scan-pick.tsx, #988): opened from the catalogue's
 * search box to find one pin. There is no tab bar, a Close button goes back,
 * and "That's it" hands the pin back (utils/scanPickHandoff) instead of
 * adding it here.
 */
export function ScanView({ pick = false }: { pick?: boolean }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { markViewed } = useCollection();
  const { pins, repository } = usePinCatalogue();
  const { session } = useAuth();
  // Nothing is sent to the identification service until the collector agrees (#501).
  const consent = useAiPhotoConsent();
  // Collector board scans (#924): only once the flag is on for this collector.
  const boardScan = useFeature('collector_board_scan');
  const access = useMyAccess();

  const [scanState, setScanState] = useState<ScanState>('idle');
  const [captured, setCaptured] = useState<CapturedImage | null>(null);
  const [matches, setMatches] = useState<Match[]>([]);
  /** The server's picture check confirmed none of the matches: ask rather than assert. */
  const [notSure, setNotSure] = useState(false);
  const [insights, setInsights] = useState<ImageInsights | null>(null);
  // When the photo was sent, so the progress steps start from then (not while the permission sheet is up).
  const [sentAt, setSentAt] = useState(0);
  // How long the latest scan took (admin scan details).
  const [scanTiming, setScanTiming] = useState<ScanTiming | null>(null);
  const prepareMsRef = useRef<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // A failed identify (offline, timeout, server…) in plain words (UX-046).
  const [failure, setFailure] = useState<UserError | null>(null);
  // The scan cooldown (429): Try again comes back only once it has passed.
  const [cooledDown, setCooledDown] = useState<UserError | null>(null);
  const [noMatchFound, setNoMatchFound] = useState(false);
  // The photo shows several pins (a board, a lanyard): ask for one at a time,
  // with "identify anyway" for a single pin with dangles or many characters.
  const [severalPins, setSeveralPins] = useState<{ count: number | null } | null>(null);
  // The photo the collector said is one pin: Try again keeps that choice.
  const onePinPhoto = useRef<string | null>(null);
  // "None of these" keeps the photo and offers ways forward instead of resetting.
  const [showRecovery, setShowRecovery] = useState(false);
  const [showRetakeTips, setShowRetakeTips] = useState(false);
  // "That's it" adds the pin in place (UX-005); a new scan starts a fresh result.
  const [quickAddPin, setQuickAddPin] = useState<CataloguePin | null>(null);
  // "Scan next" (UX-061, #264): pins added from this visit to the scan
  // screen, and which result the latest add came from.
  const [sessionAdded, setSessionAdded] = useState<string[]>([]);
  const [addedOnResult, setAddedOnResult] = useState<number | null>(null);
  // The live camera only runs while this tab is on screen.
  const [focused, setFocused] = useState(false);
  // Opening a match's Pin detail is a quick look: coming back keeps the result.
  const keepResultOnLeave = useRef(false);
  const resetRef = useRef<() => void>(() => {});
  useFocusEffect(useCallback(() => {
    setFocused(true);
    keepResultOnLeave.current = false;
    return () => {
      setFocused(false);
      // Leaving the scan screen ends the session.
      setSessionAdded([]);
      setAddedOnResult(null);
      // …and clears the last scan, so Find a Pin opens ready for the next
      // one (#354). Any identification still running is dropped.
      if (!keepResultOnLeave.current) resetRef.current();
    };
  }, []));
  const scrollRef = useRef<ScrollView>(null);
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  // Square live preview, as wide as the screen allows (capped for tall phones).
  const viewfinderHeight = LIVE_CAMERA ? Math.min(screenWidth - 32, 420) : 300;
  const [resultKey, setResultKey] = useState(0);
  const shutterAnim = useRef(new Animated.Value(1)).current;
  // Each identification run has an id; a cancelled or superseded run's
  // result is ignored when it arrives (UX-008a).
  const identifyRun = useRef(0);
  // The current result's scan id, and whether its outcome was sent (#113).
  const scanIdRef = useRef<string | null>(null);
  const outcomeSent = useRef<string | null>(null);
  /** Record what the collector picked: a pin, or null for "None of these". */
  const sendOutcome = (chosenPinId: string | null) => {
    const key = `${scanIdRef.current}:${chosenPinId ?? 'none'}`;
    if (!scanIdRef.current || outcomeSent.current === key) return;
    outcomeSent.current = key;
    recordScanOutcome(scanIdRef.current, chosenPinId, session?.access_token);
  };

  const topPad = Platform.OS === 'web' && !pick ? Math.max(insets.top, 67) : insets.top;
  // Clears the floating web tab bar (#260). Pick mode has no tab bar.
  const botPad = pick ? insets.bottom + 24 : tabScreenBottomPad(insets.bottom + 80);
  // Before a photo (no live camera), the card gives way so all three actions
  // fit above the tab bar on a 320×568 screen (WP3).
  const idleHeight = idleViewfinderHeight(screenHeight, topPad + 16, botPad);
  const compactIdle = idleHeight < IDLE_VIEWFINDER_MAX;

  const flashShutter = useCallback(
    (cb?: () => void) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      Animated.sequence([
        Animated.timing(shutterAnim, { toValue: 0, duration: 80, useNativeDriver: true }),
        Animated.timing(shutterAnim, { toValue: 1, duration: 120, useNativeDriver: true }),
      ]).start(() => cb?.());
    },
    [shutterAnim],
  );

  // ── Shared: accept a picked/captured asset ───────────────────────────────────
  async function handlePickerResult(result: ImagePicker.ImagePickerResult) {
    if (result.canceled || !result.assets?.[0]) return;
    await handleAsset(result.assets[0]);
  }

  /** A photo from the picker or the live camera (already cropped to its frame). */
  async function handleAsset(asset: ScanCameraPhoto) {
    // Identify straight away, no separate tap (UX-008a). The photo shows
    // with the progress overlay while it is shrunk and sent.
    const run = ++identifyRun.current;
    flashShutter();
    clearResult();
    setCaptured({ uri: asset.uri, base64: '', mimeType: 'image/jpeg' });
    setScanState('identifying');

    // Shrink before upload (UX-050): the preview keeps the original photo.
    let photo: ScanPhoto;
    const prepareStart = Date.now();
    try {
      photo = await prepareScanPhoto(asset.uri, asset.width, asset.height);
      prepareMsRef.current = Date.now() - prepareStart;
    } catch (err) {
      if (run !== identifyRun.current) return;
      toUserError(err, 'scan-photo');
      setCaptured(null);
      setScanState('idle');
      Alert.alert('Could not read image', 'Please try again.');
      return;
    }
    if (run !== identifyRun.current) return;

    const image: CapturedImage = { uri: asset.uri, base64: photo.base64, mimeType: photo.mimeType };
    setCaptured(image);
    runIdentify(image, run);
  }

  // ── Scan Pin (camera) — falls back to the photo library on web, where no
  // camera is available. ──────────────────────────────────────────────────────
  async function handleScanPin() {
    setErrorMsg(null);
    setFailure(null);

    // With the live camera, scanning again means back to the preview.
    if (LIVE_CAMERA) {
      identifyRun.current += 1;
      clearResult();
      setCaptured(null);
      setMatches([]);
      setScanState('idle');
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      return;
    }

    const launcher = Platform.OS === 'web'
      ? ImagePicker.launchImageLibraryAsync
      : ImagePicker.launchCameraAsync;

    if (Platform.OS !== 'web') {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Camera access needed',
          'Please allow camera access in Settings so PinHunt can scan your pins.',
        );
        return;
      }
    }

    const result = await launcher({
      mediaTypes: 'images',
      // Full quality here: prepareScanPhoto does the one lossy re-encode.
      quality: 1,
      allowsEditing: true,
      aspect: [1, 1],
    });

    await handlePickerResult(result);
  }

  // ── Choose Photo (library) ───────────────────────────────────────────────────
  async function handleChoosePhoto() {
    setErrorMsg(null);
    setFailure(null);

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: 'images',
      // Full quality here: prepareScanPhoto does the one lossy re-encode.
      quality: 1,
      allowsEditing: true,
      aspect: [1, 1],
    });

    await handlePickerResult(result);
  }

  // ── Identify ─────────────────────────────────────────────────────────────────
  function clearResult() {
    setErrorMsg(null);
    setFailure(null);
    setNoMatchFound(false);
    setShowRecovery(false);
    setSeveralPins(null);
  }

  async function runIdentify(image: CapturedImage, run = ++identifyRun.current, options: IdentifyOptions = { checkSeveralPins: true }) {
    clearResult();
    setScanState('identifying');

    // Ask first (#501). "Not now" keeps the photo on screen, with
    // Identify Pin to ask again and Search as the way round.
    if (!(await consent.ensure())) {
      if (run === identifyRun.current) setScanState('captured');
      return;
    }
    if (run !== identifyRun.current) return;
    const requestStart = Date.now();
    setSentAt(requestStart);
    // Only the first identify of a freshly shrunk photo counts its shrinking.
    const prepareMs = prepareMsRef.current;
    prepareMsRef.current = null;
    setScanTiming(null);

    try {
      scanIdRef.current = null;
      const { matches: rawMatches, imageInsights, scanId, notSure: unsure, severalPins: several, pinCount, serverTimings, cached } = await identifyPin(
        image.base64,
        image.mimeType,
        session?.access_token,
        options,
      );
      if (run !== identifyRun.current) return;
      if (several) {
        // Nothing from an earlier photo should pre-fill Search.
        setInsights(null);
        setSeveralPins({ count: pinCount });
        setScanState('captured');
        return;
      }
      scanIdRef.current = scanId;
      setInsights(imageInsights);

      // The cached list only holds part of the catalogue — fetch any matched
      // pin that isn't cached directly from the repository.
      const { resolved, lookupError, hadLookupError } = await resolveScanMatches(
        rawMatches,
        pins,
        repository ? id => repository.getPinById(id) : undefined,
      );
      if (run !== identifyRun.current) return;

      if (resolved.length === 0) {
        // A failed lookup is not "not in our catalogue" (#669).
        if (hadLookupError) {
          setFailure(toUserError(lookupError, 'scan'));
          setScanState('captured');
          return;
        }
        setNoMatchFound(true);
        setScanState('captured');
        return;
      }

      setScanTiming({ prepareMs, requestMs: Date.now() - requestStart, server: serverTimings, cached });
      setMatches(resolved);
      setNotSure(unsure);
      setResultKey(k => k + 1);
      setScanState('results');
    } catch (err) {
      if (run !== identifyRun.current) return;
      setFailure(toUserError(err, 'scan'));
      setScanState('captured');
    }
  }

  useEffect(() => {
    if (typeof failure?.retry !== 'number') return;
    const shown = failure;
    const timer = setTimeout(() => setCooledDown(shown), failure.retry);
    return () => clearTimeout(timer);
  }, [failure]);
  // Daily limit or a too-large photo: trying again can't help (retry false).
  const retryBlocked = failure?.retry === false;
  const coolingDown = typeof failure?.retry === 'number' && cooledDown !== failure;
  const canRetry = !retryBlocked && !coolingDown;
  // Today's limit: neither another photo nor another try will work.
  const dailyLimit = failure?.kind === 'limit' && retryBlocked;

  /** Identify the current photo again (after Cancel, or Try again). */
  const handleIdentify = () => {
    if (!captured?.base64) return;
    runIdentify(captured, ++identifyRun.current, { checkSeveralPins: onePinPhoto.current !== captured.uri });
  };

  /** "It's one pin": identify this photo without the several-pins check. */
  const identifyAnyway = () => {
    if (!captured?.base64) return;
    onePinPhoto.current = captured.uri;
    runIdentify(captured, ++identifyRun.current, { checkSeveralPins: false });
  };

  /** Stop waiting for this identification; the photo is kept if it's ready. */
  const cancelIdentify = () => {
    identifyRun.current += 1;
    if (captured?.base64) {
      setScanState('captured');
    } else {
      setCaptured(null);
      setScanState('idle');
    }
  };

  const retakeWhileIdentifying = () => {
    cancelIdentify();
    handleScanPin();
  };

  // ── Confirm match: "That's it" adds the pin without leaving the scan ─────────
  const handleConfirm = (pin: CataloguePin) => {
    sendOutcome(pin.id);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    markViewed(pin.id);
    if (pick) {
      // Back to the catalogue, which shows and selects it (#988).
      setScanPick({ id: pin.id, title: pin.title });
      router.back();
      return;
    }
    setQuickAddPin(pin);
  };

  // Pick mode: back to where the scanner was opened, nothing changed there.
  const closePick = () => router.back();
  // "Search by name": in pick mode the catalogue's search is right behind.
  const searchByName = () => (pick ? closePick() : router.push('/search'));
  // …so it says where it goes.
  const searchLabel = pick ? 'Back to search' : 'Search by name';

  // Tapping the match always opens Pin detail, photo or not.
  const handleOpenPin = (pin: CataloguePin) => {
    markViewed(pin.id);
    keepResultOnLeave.current = true;
    router.push({ pathname: '/pin/[id]', params: { id: pin.id } });
  };

  // A matched pin with no catalogue photo offers "Add your photo", straight
  // into the contribution flow with this scan's photo as the starting image
  // (they can still take a new one there). This reverses the earlier "a scan
  // never routes into contribution" decision. Choosing it confirms the match.
  const handleAddPhoto = (pin: CataloguePin) => {
    if (!captured?.base64) return;
    sendOutcome(pin.id);
    markViewed(pin.id);
    keepResultOnLeave.current = true;
    setScanPhotoForContribution({
      pinId: pin.id, userId: session?.user?.id, uri: captured.uri, base64: captured.base64, mimeType: captured.mimeType,
    });
    router.push({ pathname: '/contribute-image/[pinId]', params: { pinId: pin.id, from: 'scan' } });
  };

  const handleReset = () => {
    identifyRun.current += 1;
    scanIdRef.current = null;
    setScanState('idle');
    setCaptured(null);
    setMatches([]);
    setInsights(null);
    setErrorMsg(null);
    setFailure(null);
    setNoMatchFound(false);
    setShowRecovery(false);
    setSeveralPins(null);
  };
  resetRef.current = handleReset;

  // ── "None of these": recovery that keeps the photo ───────────────────────────
  const openRecovery = async () => {
    sendOutcome(null);
    setShowRecovery(true);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50);
    try {
      const seen = Number(await AsyncStorage.getItem(RETAKE_TIPS_KEY)) || 0;
      setShowRetakeTips(seen < RETAKE_TIPS_LIMIT);
      if (seen < RETAKE_TIPS_LIMIT) await AsyncStorage.setItem(RETAKE_TIPS_KEY, String(seen + 1));
    } catch {
      setShowRetakeTips(false);
    }
  };

  const searchFromScan = () => {
    if (pick) return closePick();
    const q = recoveryQuery(insights);
    router.push(q ? { pathname: '/search', params: { q } } : '/search');
  };

  const recoverySet = sharedCandidateSet(matches.map(m => m.pin.collection));

  // ── Hand off to Add Pin ───────────────────────────────────────────────────────
  // Carries the already-captured photo forward, plus any characters the AI
  // scan recognised, so the user doesn't have to start from scratch. The
  // text, logo and shared set it saw go as tap-to-use hints (UX-011).
  const handleAddPinInstead = () => {
    if (!captured) return;
    router.push({
      pathname: '/add-pin',
      params: {
        frontUri: captured.uri,
        characters: (insights?.characters.length
          ? insights.characters
          : sharedCandidateCharacters(matches.map(m => m.pin.characters))).join(', '),
        nameHint: insights?.textOnPin ?? '',
        brandHint: insights?.logos[0] ?? '',
        setHint: recoverySet ?? '',
      },
    });
  };

  // ── Ready to scan: a full-screen camera (#392) ──────────────────────────────
  // Like the iPhone camera: the frame in the middle, the shutter bottom-middle
  // with the library on its left and the torch on its right, above the tab
  // bar. Search sits at the top. Once a photo is taken the screen below takes
  // over (identifying, matches).
  if (LIVE_CAMERA && scanState === 'idle') {
    return (
      <View style={[styles.root, styles.fullCamera]}>
        <ScanCamera
          active={focused}
          onCapture={photo => { void handleAsset(photo); }}
          onError={() => Alert.alert('Could not take the photo', 'Please try again, or choose a photo.')}
          onLibrary={handleChoosePhoto}
          controlsBottom={botPad}
        />
        <View pointerEvents="box-none" style={[styles.fullTop, { top: topPad + 8 }]}>
          {pick ? (
            <View style={styles.fullPickBar}>
              <Text accessibilityRole="header" style={[styles.fullTitle, { flex: 1 }]}>Scan a pin</Text>
              <TouchableOpacity
                onPress={closePick}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Close scanner"
                hitSlop={8}
                style={styles.fullClose}
              >
                <Feather name="x" size={20} color="#fff" />
              </TouchableOpacity>
            </View>
          ) : (
            <>
              <Text accessibilityRole="header" style={styles.fullTitle}>Find a Pin</Text>
              <TouchableOpacity
                onPress={searchByName}
                activeOpacity={0.85}
                accessibilityRole="button"
                style={styles.fullSearch}
              >
                <Feather name="search" size={16} color="#fff" />
                <Text style={styles.fullSearchText}>Search by name</Text>
              </TouchableOpacity>
            </>
          )}
          {errorMsg && (
            <View style={[styles.errorBanner, styles.fullError, { backgroundColor: colors.homeSurface, borderColor: colors.destructive + '40' }]}>
              <Feather name="alert-circle" size={14} color={colors.destructive} />
              <Text style={[styles.errorText, { color: colors.destructive }]}>{errorMsg}</Text>
            </View>
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: topPad + 16, paddingBottom: botPad, flexGrow: 1 }}
      >
        {/* ── Header ── */}
        <View style={[styles.headerRow, styles.headerWithAction, scanState === 'results' && styles.headerResults]}>
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.homeInk }]}>{pick ? 'Scan a pin' : 'Find a Pin'}</Text>
            {/* The how-to line only helps before a scan; after it, it crowds the result. */}
            {scanState === 'idle' && (
              <Text style={[styles.headerSub, { color: colors.homeMuted }]}>
                {pick ? 'Take or choose a photo of one pin' : 'Scan, upload or search for a pin'}
              </Text>
            )}
          </View>
          {/* Done with this scan: back to the camera in one tap (#354). In
              pick mode Close sits here, and Retake / "Scan another pin" do this. */}
          {scanState !== 'idle' && !pick && (
            <Button label="Start again" icon="x" variant="secondary" size="compact" fullWidth={false} onPress={handleReset} />
          )}
          {pick && (
            <TouchableOpacity
              onPress={closePick}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Close scanner"
              hitSlop={8}
              style={[styles.pickClose, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
            >
              <Feather name="x" size={18} color={colors.homeInk} />
            </TouchableOpacity>
          )}
        </View>

        {/* ── Viewfinder (hidden once there's a result: the comparison shows the photo) ── */}
        {scanState !== 'results' && (
        <View style={[styles.viewfinderWrap, { marginHorizontal: 16 }]}>
          <Animated.View
            style={[
              styles.viewfinder,
              { height: scanState === 'idle' ? idleHeight : noMatchFound || severalPins ? Math.min(viewfinderHeight, 160) : viewfinderHeight, backgroundColor: '#0a0a18', borderRadius: 18, opacity: shutterAnim },
            ]}
          >
            {scanState === 'idle' && !LIVE_CAMERA && (
              <TouchableOpacity
                style={styles.viewfinderPlaceholder}
                onPress={handleScanPin}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="Scan a pin with the camera"
              >
                <Feather name="camera" size={compactIdle ? 32 : 48} color="rgba(255,255,255,0.25)" />
                <Text style={styles.viewfinderHint}>Point camera at your pin</Text>
                <Text style={styles.viewfinderHintSub}>
                  {Platform.OS === 'web' ? 'Select a photo from your library' : 'Works best in good light on a plain background'}
                </Text>
              </TouchableOpacity>
            )}

            {captured && scanState !== 'idle' && (
              <Image source={{ uri: captured.uri }} style={styles.capturedImage} />
            )}

            {scanState === 'identifying' && (
              <View style={styles.overlay}>
                <View style={[styles.scanLine, { backgroundColor: colors.homeCoral }]} />
                <ActivityIndicator color="#fff" size="large" />
                {/* Step by step, so the wait reads as progress (TestFlight feedback, 8 Nov). */}
                <ScanProgress key={sentAt} color="#fff" dimColor="rgba(255,255,255,0.35)" />
              </View>
            )}

            {!(LIVE_CAMERA && scanState === 'idle') && (
              <>
                <CornerMarker corner="tl" color={colors.homeSand} />
                <CornerMarker corner="tr" color={colors.homeSand} />
                <CornerMarker corner="bl" color={colors.homeSand} />
                <CornerMarker corner="br" color={colors.homeSand} />
              </>
            )}
          </Animated.View>
        </View>
        )}

        {/* ── Error banner ── */}
        {errorMsg && (
          <View style={[styles.errorBanner, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive + '40' }]}>
            <Feather name="alert-circle" size={14} color={colors.destructive} />
            <Text style={[styles.errorText, { color: colors.destructive }]}>{errorMsg}</Text>
          </View>
        )}

        {/* ── A failed identify: plain words, Try again + Search instead ── */}
        {failure && scanState === 'captured' && (
          <ErrorState
            compact
            error={failure}
            onRetry={canRetry ? handleIdentify : undefined}
            secondary={{ label: searchLabel, icon: 'search', onPress: searchFromScan }}
            style={styles.failure}
          />
        )}

        {/* ── No match: it's probably not in the catalogue yet, so adding it
             is the main action, with search and a retake as the way round. ── */}
        {noMatchFound && scanState === 'captured' && (
          <View
            style={[styles.recoveryCard, styles.noMatchCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
            accessibilityLabel="No match found. Options"
          >
            <Text accessibilityRole="header" style={[styles.recoveryTitle, { color: colors.homeInk }]}>Not in our catalogue yet</Text>
            <Text style={[styles.recoverySub, { color: colors.homeMuted }]}>
              We couldn't match this pin. Add it with your photo and help other collectors find it.
            </Text>
            <Button label="Add this pin" icon="plus-circle" onPress={handleAddPinInstead} style={styles.noMatchPrimary} />
            <RecoveryOption
              icon="search"
              label="Search the catalogue"
              detail={recoveryQuery(insights) ? `for “${recoveryQuery(insights)}”` : undefined}
              onPress={searchFromScan}
              colors={colors}
            />
            <RecoveryOption icon="camera" label="Retake the photo" onPress={handleScanPin} colors={colors} />
          </View>
        )}

        {/* ── Several pins in the photo: scan finds one pin at a time. A
             single pin with dangles, sliders or several characters can
             still be identified as it is. ── */}
        {severalPins && scanState === 'captured' && (
          <View
            style={[styles.recoveryCard, styles.noMatchCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
            accessibilityLabel="This photo shows several pins. Options"
          >
            <Text accessibilityRole="header" style={[styles.recoveryTitle, { color: colors.homeInk }]}>This looks like several pins</Text>
            <Text style={[styles.recoverySub, { color: colors.homeMuted }]}>
              {severalPins.count ? `We can see about ${severalPins.count} pins. ` : ''}
              Scan identifies one pin at a time. Take a photo of just the pin you want, filling the frame.
            </Text>
            <Button label="Take a photo of one pin" icon="camera" onPress={handleScanPin} style={styles.noMatchPrimary} />
            <RecoveryOption
              icon="cpu"
              label="It's one pin, identify anyway"
              detail="Dangles, a slider or several characters"
              onPress={identifyAnyway}
              colors={colors}
            />
            {boardScan.enabled && !pick && (
              <RecoveryOption
                icon="grid"
                label="Scan the whole board"
                detail="Find every pin, then pick which to add"
                onPress={() => router.push('/board-scan')}
                colors={colors}
              />
            )}
            <RecoveryOption icon="search" label={searchLabel} onPress={searchFromScan} colors={colors} />
          </View>
        )}

        {/* ── Controls ── */}
        <View style={styles.controls}>
          {scanState === 'idle' && (
            <>
              {/* With the live camera, its shutter is the scan button. */}
              {!LIVE_CAMERA && <Button label="Scan Pin" icon="camera" onPress={handleScanPin} />}
              <Button label="Choose Photo" icon="image" variant="secondary" onPress={handleChoosePhoto} />
              <Button label={searchLabel} icon="search" variant="text" fullWidth onPress={searchByName} />
              {boardScan.enabled && !pick && (
                <Button label="Scan a whole board" icon="grid" variant="text" fullWidth onPress={() => router.push('/board-scan')} />
              )}
            </>
          )}

          {/* A failure has its own Try again, so the row (and its second
               Identify Pin) stays hidden; Retake sits under the error (#672). */}
          {scanState === 'captured' && !noMatchFound && !severalPins && !failure && (
            <>
              <View style={styles.captureRow}>
                <Button label="Retake" icon="refresh-cw" variant="secondary" onPress={handleScanPin} style={styles.retakeBtn} />
                <Button label="Identify Pin" icon="cpu" onPress={handleIdentify} style={styles.identifyBtn} />
              </View>
              {/* The way round after "Not now" on the photo consent. */}
              <Button label={searchLabel} icon="search" variant="text" fullWidth onPress={searchByName} />
            </>
          )}
          {scanState === 'captured' && failure && !dailyLimit && (
            <Button label="Retake" icon="refresh-cw" variant="text" fullWidth onPress={handleScanPin} />
          )}

          {/* The photo's overlay shows progress; Retake or stop at any point (UX-008a). */}
          {scanState === 'identifying' && (
            <View style={styles.captureRow}>
              <Button label="Retake" icon="refresh-cw" variant="secondary" onPress={retakeWhileIdentifying} style={styles.halfBtn} />
              <Button label="Cancel" icon="x" variant="secondary" onPress={cancelIdentify} style={styles.halfBtn} />
            </View>
          )}

        </View>

        {/* ── Match results ── */}
        {scanState === 'results' && (
          <View style={styles.matchesSection}>
            {captured && (
              <ScanResult
                key={resultKey}
                photoUri={captured.uri}
                candidates={matches}
                insights={insights}
                showDetails={access.isAdmin || access.isAppCreator}
                timing={scanTiming}
                onConfirm={handleConfirm}
                onOpenPin={handleOpenPin}
                onAddPhoto={handleAddPhoto}
                onNoneOfThese={openRecovery}
                recoveryOpen={showRecovery}
                notSure={notSure}
              />
            )}
            {showRecovery && (
              <View
                style={[styles.recoveryCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
                accessibilityLabel="Not the right pin? Options"
              >
                <Text style={[styles.recoveryTitle, { color: colors.homeInk }]}>Not the right pin?</Text>
                <Text style={[styles.recoverySub, { color: colors.homeMuted }]}>Your photo is kept. Try one of these:</Text>

                <RecoveryOption
                  icon="search"
                  label="Search the catalogue"
                  detail={recoveryQuery(insights) ? `for “${recoveryQuery(insights)}”` : undefined}
                  onPress={searchFromScan}
                  colors={colors}
                />
                {recoverySet && (
                  <RecoveryOption
                    icon="grid"
                    label="Browse this set"
                    detail={recoverySet}
                    onPress={() => router.push({ pathname: '/set/[collection]', params: { collection: recoverySet } })}
                    colors={colors}
                  />
                )}
                <RecoveryOption
                  icon="camera"
                  label="Retake the photo"
                  onPress={handleScanPin}
                  colors={colors}
                />
                {showRetakeTips && (
                  <View style={styles.tips} accessibilityLabel={`Tips: ${RETAKE_TIPS.join(', ')}`}>
                    {RETAKE_TIPS.map(tip => (
                      <View key={tip} style={styles.tipRow}>
                        <Feather name="check" size={12} color={colors.homeMuted} />
                        <Text style={[styles.tipText, { color: colors.homeMuted }]}>{tip}</Text>
                      </View>
                    ))}
                  </View>
                )}
                {/* Still not there? Adding it is a clear button, not the last row. */}
                <Button
                  label="Add this pin"
                  icon="plus-circle"
                  variant="secondary"
                  onPress={handleAddPinInstead}
                  style={styles.recoveryAdd}
                />
                <Text style={[styles.recoveryAddHint, { color: colors.homeMuted }]}>
                  Not in the catalogue? Add it with your photo.
                </Text>
              </View>
            )}
            {addedOnResult === resultKey ? (
              // Sorting a pile of pins: the next scan is one tap (UX-061).
              <View style={styles.scanNext}>
                <Button label="Scan next pin" icon="camera" fullWidth onPress={handleScanPin} />
                <Text accessibilityLiveRegion="polite" style={[styles.scanNextCount, { color: colors.homeMuted }]}>
                  {sessionAdded.length} {sessionAdded.length === 1 ? 'pin' : 'pins'} added this session
                </Text>
              </View>
            ) : (
              <Button label="Scan another pin" icon="camera" variant="text" fullWidth onPress={handleScanPin} />
            )}

          </View>
        )}

      </ScrollView>

      <QuickAddSheet
        pin={quickAddPin}
        onClose={() => setQuickAddPin(null)}
        onAdded={pinId => {
          setSessionAdded(prev => (prev.includes(pinId) ? prev : [...prev, pinId]));
          setAddedOnResult(resultKey);
        }}
      />
      {consent.sheet}

    </View>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Full-screen camera (#392)
  fullCamera: { backgroundColor: '#0a0a18' },
  fullTop: { position: 'absolute', left: 16, right: 16, gap: 10 },
  fullTitle: { color: '#fff', fontSize: 24, fontFamily: 'Inter_700Bold', textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 6 },
  fullPickBar: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  fullClose: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  pickClose: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  fullSearch: {
    flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'stretch', minHeight: 44,
    paddingHorizontal: 14, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.45)',
  },
  fullSearchText: { color: '#fff', fontSize: 14, fontFamily: 'Inter_500Medium' },
  fullError: { marginHorizontal: 0 },
  scanNext: { gap: 6, marginTop: 4, marginHorizontal: 16 },
  scanNextCount: { fontSize: 12.5, fontFamily: 'Inter_500Medium', textAlign: 'center' },
  root: { flex: 1 },
  headerRow: { paddingHorizontal: 16, marginBottom: 12 },
  headerWithAction: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headerResults: { marginBottom: 24 },
  headerTitle: { fontSize: 28, fontFamily: 'Inter_700Bold' },
  headerSub: { fontSize: 13, fontFamily: 'Inter_400Regular', marginTop: 2 },
  // Search
  // Or divider
  // Viewfinder
  viewfinderWrap: { marginBottom: 16 },
  viewfinder: {
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  viewfinderPlaceholder: { alignItems: 'center', gap: 10, paddingHorizontal: 32 },
  viewfinderHint: { color: 'rgba(255,255,255,0.45)', fontFamily: 'Inter_500Medium', fontSize: 15 },
  viewfinderHintSub: { color: 'rgba(255,255,255,0.25)', fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center' },
  capturedImage: { width: '100%', height: '100%', resizeMode: 'cover' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 14,
  },
  scanLine: {
    position: 'absolute',
    top: '40%',
    left: 20,
    right: 20,
    height: 2,
    opacity: 0.7,
    borderRadius: 1,
  },
  confirmedIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Corner markers
  corner: { position: 'absolute', width: 24, height: 24, borderWidth: 3 },
  cornerTop: { top: 12, borderBottomWidth: 0 },
  cornerBottom: { bottom: 12, borderTopWidth: 0 },
  cornerLeft: { left: 12, borderRightWidth: 0 },
  cornerRight: { right: 12, borderLeftWidth: 0 },
  // Error
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  errorText: { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  failure: { marginHorizontal: 16, marginBottom: 12 },
  // Controls
  controls: { paddingHorizontal: 16, gap: 12 },
  captureRow: { flexDirection: 'row', gap: 12 },
  // Retake keeps its natural width so its label never wraps at 320 pt;
  // Identify Pin takes the rest (UX-058, #261).
  retakeBtn: { flexShrink: 0 },
  identifyBtn: { flex: 1 },
  halfBtn: { flex: 1 },

  // Confirmed
  confirmedBlock: { gap: 12 },
  confirmedCard: {
    flexDirection: 'row',
    overflow: 'hidden',
    borderWidth: 1,
  },
  confirmedCardImage: { width: 80, height: 80, resizeMode: 'cover' },
  confirmedCardInfo: { flex: 1, padding: 12, gap: 4 },
  confirmedCardTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  confirmedCardBrand: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  confirmedStatus: { fontSize: 13, fontFamily: 'Inter_600SemiBold', marginTop: 4 },
  confirmedActions: { flexDirection: 'row', gap: 12 },
  boardsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    paddingVertical: 12,
    marginBottom: 12,
  },
  boardsBtnLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  // Matches
  matchesSection: { marginTop: 4, gap: 10 },
  recoveryCard: { borderWidth: 1, borderRadius: 18, paddingHorizontal: 16, paddingTop: 14, marginTop: 4, marginBottom: 12, marginHorizontal: 16 },
  recoveryTitle: { fontSize: 16, fontFamily: 'Inter_700Bold' },
  recoverySub: { fontSize: 13, fontFamily: 'Inter_400Regular', marginTop: 2, marginBottom: 8 },
  recoveryOption: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 8 },
  recoveryLabel: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  recoveryDetail: { fontSize: 12.5, fontFamily: 'Inter_400Regular', marginTop: 1 },
  noMatchCard: { marginTop: 0 },
  noMatchPrimary: { marginTop: 4, marginBottom: 8 },
  recoveryAdd: { marginTop: 12 },
  recoveryAddHint: { fontSize: 12.5, fontFamily: 'Inter_400Regular', textAlign: 'center', marginTop: 6, marginBottom: 8 },
  tips: { paddingLeft: 30, paddingBottom: 8, gap: 4 },
  tipRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  tipText: { fontSize: 12.5, fontFamily: 'Inter_400Regular' },
  // Tips
});
