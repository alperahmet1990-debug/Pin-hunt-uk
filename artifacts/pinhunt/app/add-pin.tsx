/**
 * Add Pin — photo-first (Early Contributor Programme, #394; was UX-011, #121).
 *
 * Steps (#612):
 *  0 — Photo: the front photo, the image-rights tick and an optional back
 *      photo. "Take Photo" opens the full-screen pin camera (#392) on
 *      iOS/Android. The photo is cleaned up and the AI scan starts on it.
 *  1 — Check: "Is it one of these?". The collector answers "Yes, it's this
 *      one" (opens that pin, no submission) or "No, it's new". Skipped when
 *      the photo came from the scan screen's "can't find it", which already
 *      asked.
 *  2 — Details: the pin's name (required), the park (a picker, stored as
 *      `releaseLocation`) and the year; set and characters prefilled from the
 *      AI's guesses (marked as suggestions); the rest under "More details".
 *      An "Already in the catalogue?" check runs on the name. Submit is here.
 *  then — Confirmation
 *
 * The AI never blocks: a scan failure, timeout or daily cap says so on the
 * Check step and lets the collector carry on, and "Continue without
 * checking" skips a slow scan. What it suggested goes with the submission as
 * hints for the admin's duplicate check (`aiIdentification`).
 *
 * Submits via POST /pin-submissions on the API server rather than talking
 * to Supabase directly — the server runs the front photo through Pixian.ai
 * to normalize it (uniform white background, cropped and centered) before
 * storing it, the same way contribute-pin-image.ts does for existing pins.
 * That normalized photo is what becomes the pin's public catalogue image
 * if an admin approves the submission. The submission lands in the
 * pin_submissions review queue (status 'submitted') — an admin must
 * approve it before it becomes a real, publicly visible catalogue pin.
 *
 * Can be reached directly, or from the scan screen's "can't find it" flow
 * (which pre-fills a captured photo, the characters the AI scan
 * recognised, and its name / brand / set guesses, editable, #301). Search, the
 * catalogue, and the contributor screen also link here when a pin is
 * missing, passing what the user typed as the `name` param.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useAiPhotoConsent } from '@/hooks/useAiPhotoConsent';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { useAuth } from '@/context/AuthContext';
import { compressSubmissionImage, pickSubmissionImage, type PickedImage } from '@/utils/submissionImage';
import { API_BASE } from '@/lib/apiBase';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { PinImage } from '@/components/ui/PinImage';
import { getPinImageSource } from '@/utils/pinImage';
import { localDuplicateCandidates, MIN_DUPLICATE_QUERY, OTHER_PARK, PARKS, parkChoice, scanHint, setSuggestions, submissionDisplayName } from '@/utils/suggestPin';
import { identifyPin } from '@/utils/identifyPin';
import { sharedCandidateSet } from '@/utils/scanRecovery';
import { FullScreenCamera } from '@/components/scan/FullScreenCamera';
import type { ScanCameraPhoto } from '@/components/scan/ScanCamera';
import type { CataloguePin, SubmissionCheckAnswer } from '@workspace/pin-repository';
import { radius, spacing } from '@/constants/theme';
import { validateSubmissionFields } from '@/utils/submissionValidation';

// ─── Constants ────────────────────────────────────────────────────────────────

const EDITION_TYPES = [
  { value: 'unknown',         label: 'Unknown' },
  { value: 'open_edition',    label: 'Open Edition' },
  { value: 'limited_edition', label: 'Limited Edition' },
  { value: 'limited_release', label: 'Limited Release' },
  { value: 'mystery',         label: 'Mystery' },
  { value: 'hidden_disney',   label: 'Hidden Disney' },
] as const;

type EditionValue = (typeof EDITION_TYPES)[number]['value'];

const STEPS = ['Photo', 'Check', 'Details'];
const CHECK_STEP = 1;
const DETAILS_STEP = 2;

/** The live pin camera is native-only; web keeps the photo picker. */
const LIVE_CAMERA = Platform.OS !== 'web';

const RIGHTS_TEXT = 'I took this photo and PinHunt may use it as this pin\u2019s catalogue image.';

interface AiMatch { pin: CataloguePin; confidence: number }
type AiStatus = 'off' | 'running' | 'done' | 'unavailable';

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface FormErrors {
  proposedName?: string;
  releaseYear?: string;
  editionSize?: string;
}

// ─── Step indicator ───────────────────────────────────────────────────────────

function StepIndicator({ current, colors }: { current: number; colors: ReturnType<typeof useColors> }) {
  return (
    <View style={styles.stepRow}>
      {STEPS.map((label, i) => {
        const done   = i < current;
        const active = i === current;
        return (
          <React.Fragment key={label}>
            <View style={styles.stepItem}>
              <View style={[
                styles.stepDot,
                {
                  borderColor: active || done ? colors.homeCoral : colors.homeLine,
                  backgroundColor: done ? colors.homeCoral : active ? colors.homeCoral + '22' : 'transparent',
                },
              ]}>
                {done
                  ? <Feather name="check" size={10} color={colors.homeSurface} />
                  : <Text style={[styles.stepNum, { color: active ? colors.homeCoral : colors.homeMuted }]}>{i + 1}</Text>
                }
              </View>
              <Text style={[styles.stepLabel, { color: active ? colors.homeCoral : colors.homeMuted }]}>
                {label}
              </Text>
            </View>
            {i < STEPS.length - 1 && (
              <View style={[styles.stepLine, { backgroundColor: i < current ? colors.homeCoral : colors.homeLine }]} />
            )}
          </React.Fragment>
        );
      })}
    </View>
  );
}

// ─── Photo step ───────────────────────────────────────────────────────────────

function PhotoStep({
  title, subtitle, uri, status, onCamera, onLibrary, colors,
}: {
  title: string;
  subtitle: string;
  uri: string | null;
  /** Clean-up progress for the picked photo (see previewFront). */
  status: PreviewStatus;
  onCamera: () => void;
  onLibrary: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View style={styles.photoStep}>
      <Text style={[styles.stepTitle, { color: colors.homeInk }]}>{title}</Text>
      <Text style={[styles.stepSub, { color: colors.homeMuted }]}>{subtitle}</Text>

      {uri ? (
        <View style={styles.previewWrap}>
          {/* Stretch, so the 100%-wide preview isn't sized to nothing. */}
          <View style={styles.previewFrame}>
            <Image source={{ uri }} style={styles.preview} resizeMode="contain" accessibilityLabel="Your photo" />
            {status === 'processing' && (
              <View style={[styles.processingOverlay, { backgroundColor: colors.homeSurface + 'CC' }]}>
                <ActivityIndicator color={colors.homeCoral} />
                <Text style={[styles.processingText, { color: colors.homeInk }]}>Cleaning up your photo…</Text>
              </View>
            )}
          </View>
          {status === 'ready' && (
            <Text style={[styles.previewNote, { color: colors.homeMuted }]}>
              This is how your photo will look in the catalogue.
            </Text>
          )}
          {(status === 'off' || status === 'failed') && (
            <View
              testID="cleanup-notice"
              accessibilityLiveRegion="polite"
              style={[styles.cleanupNotice, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
            >
              <Feather name="alert-circle" size={18} color={colors.homeCoral} style={styles.cleanupIcon} />
              <View style={styles.cleanupCopy}>
                <Text style={[styles.cleanupTitle, { color: colors.homeInk }]}>Photo not cleaned up</Text>
                <Text style={[styles.cleanupBody, { color: colors.homeMuted }]}>
                  {status === 'off'
                    ? 'Background removal isn\u2019t available right now, so your photo will be reviewed as taken, with its background. You can still submit it.'
                    : 'We couldn\u2019t remove the background from this photo, so it\u2019ll be reviewed as taken. Retake it on a plain background in good light, or submit it as it is.'}
                </Text>
              </View>
            </View>
          )}
          <TouchableOpacity
            onPress={onCamera}
            activeOpacity={0.8}
            style={[styles.retakeBtn, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          >
            <Feather name="refresh-cw" size={14} color={colors.homeInk} />
            <Text style={[styles.retakeBtnLabel, { color: colors.homeInk }]}>
              {Platform.OS === 'web' ? 'Replace' : 'Retake'}
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={[styles.photoBox, { borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}>
          <Feather name="camera" size={40} color={colors.homeMuted} />
          <Text style={[styles.photoBoxHint, { color: colors.homeMuted }]}>No photo yet</Text>
        </View>
      )}

      <View style={styles.photoActions}>
        <TouchableOpacity
          onPress={onCamera}
          activeOpacity={0.85}
          style={[styles.photoBtn, { backgroundColor: colors.homeCoral }]}
        >
          <Feather name="camera" size={18} color={colors.homeSurface} />
          <Text style={[styles.photoBtnLabel, { color: colors.homeSurface }]}>
            {Platform.OS === 'web' ? 'Choose from Library' : 'Take Photo'}
          </Text>
        </TouchableOpacity>
        {/* Web has no camera, so the first button already opens the library. */}
        {Platform.OS !== 'web' && (
          <TouchableOpacity
            onPress={onLibrary}
            activeOpacity={0.85}
            style={[styles.photoBtn, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          >
            <Feather name="image" size={18} color={colors.homeInk} />
            <Text style={[styles.photoBtnLabel, { color: colors.homeInk }]}>Choose from Library</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

// ─── Back photo (optional, #257) ──────────────────────────────────────────────

/**
 * The back of the pin: the backstamp helps the admin check the year and
 * edition. Optional, stored as taken, and only admins see it.
 */
function BackPhotoCard({
  uri, onCamera, onLibrary, onRemove, colors,
}: {
  uri: string | null;
  onCamera: () => void;
  onLibrary: () => void;
  onRemove: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View testID="back-photo-card" style={[styles.backCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.backRow}>
        {uri ? (
          <Image source={{ uri }} style={[styles.backThumb, { backgroundColor: colors.homeAqua }]} resizeMode="cover" accessibilityLabel="Back of the pin" />
        ) : (
          <View style={[styles.backThumb, styles.backThumbEmpty, { backgroundColor: colors.homeAqua }]}>
            <Feather name="rotate-ccw" size={20} color={colors.homeMuted} />
          </View>
        )}
        <View style={styles.backCopy}>
          <Text style={[styles.backTitle, { color: colors.homeInk }]}>Back of the pin (optional)</Text>
          <Text style={[styles.backBody, { color: colors.homeMuted }]}>
            The backstamp helps us check the year and edition. Only admins see it.
          </Text>
        </View>
      </View>
      <View style={styles.backActions}>
        <TouchableOpacity
          onPress={onCamera}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={uri ? 'Retake the back photo' : 'Add a back photo'}
          style={[styles.backBtn, { borderColor: colors.homeLine }]}
        >
          <Feather name="camera" size={14} color={colors.homeInk} />
          <Text style={[styles.backBtnLabel, { color: colors.homeInk }]}>
            {uri ? (Platform.OS === 'web' ? 'Replace' : 'Retake') : Platform.OS === 'web' ? 'Choose photo' : 'Add back photo'}
          </Text>
        </TouchableOpacity>
        {!uri && Platform.OS !== 'web' && (
          <TouchableOpacity
            onPress={onLibrary}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Choose a back photo from your library"
            style={[styles.backBtn, { borderColor: colors.homeLine }]}
          >
            <Feather name="image" size={14} color={colors.homeInk} />
            <Text style={[styles.backBtnLabel, { color: colors.homeInk }]}>Library</Text>
          </TouchableOpacity>
        )}
        {uri && (
          <TouchableOpacity
            onPress={onRemove}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Remove the back photo"
            style={[styles.backBtn, { borderColor: colors.homeLine }]}
          >
            <Feather name="x" size={14} color={colors.homeInk} />
            <Text style={[styles.backBtnLabel, { color: colors.homeInk }]}>Remove</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

/**
 * 'off': the server has no photo clean-up set up (e.g. staging);
 * 'failed': clean-up was tried and didn't work, or the preview didn't load.
 * Either way the photo is reviewed as taken (#300).
 */
type PreviewStatus = 'none' | 'processing' | 'ready' | 'off' | 'failed';

interface FrontPreview {
  /** Watermarked, cleaned-up JPEG as a data URI — exactly what will publish. */
  uri: string;
  /** Server-side draft submitted in place of the raw photo. */
  draftPath: string;
  cleaned: boolean;
  /** Why it wasn't cleaned up, from the server. */
  cleanupSkipped?: 'off' | 'failed';
}

// ─── Image rights (#394) ──────────────────────────────────────────────────────

function RightsCheck({ checked, onToggle, colors }: {
  checked: boolean;
  onToggle: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <TouchableOpacity
      onPress={onToggle}
      activeOpacity={0.85}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={RIGHTS_TEXT}
      style={[styles.rights, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
    >
      <View style={[
        styles.rightsBox,
        { borderColor: checked ? colors.homeCoral : colors.homeMuted, backgroundColor: checked ? colors.homeCoral : 'transparent' },
      ]}>
        {checked && <Feather name="check" size={14} color={colors.homeSurface} />}
      </View>
      <Text style={[styles.rightsText, { color: colors.homeInk }]}>{RIGHTS_TEXT}</Text>
    </TouchableOpacity>
  );
}

// ─── Check: "Is it one of these?" (#394, explicit since #612) ─────────────────

/**
 * The AI scan's catalogue matches, as a question the collector must answer:
 * "Yes, it's this one" opens that pin (no submission), "No, it's new" goes on
 * to the details. The AI never blocks: while it runs the collector can carry
 * on without it, and a failed or empty scan just says so.
 */
export function CatalogueCheck({ status, matches, onOpen, onNew, colors }: {
  status: AiStatus;
  matches: AiMatch[];
  onOpen: (pin: CataloguePin) => void;
  /** Carry on to the details, saying how (#622: sent with the submission). */
  onNew: (answer: SubmissionCheckAnswer) => void;
  colors: ReturnType<typeof useColors>;
}) {
  const action = (label: string, a11y: string, answer: SubmissionCheckAnswer, primary = false) => (
    <TouchableOpacity
      onPress={() => onNew(answer)}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={[
        styles.checkBtn,
        primary
          ? { backgroundColor: colors.homeCoral, borderColor: colors.homeCoral }
          : { backgroundColor: colors.homeSurface, borderColor: colors.homeLine },
      ]}
    >
      <Text style={[styles.navBtnLabel, { color: primary ? colors.homeSurface : colors.homeInk }]}>{label}</Text>
    </TouchableOpacity>
  );

  if (status === 'running') {
    return (
      <View testID="catalogue-check" style={styles.checkStep}>
        <Text accessibilityRole="header" style={[styles.stepTitle, { color: colors.homeInk }]}>Checking the catalogue…</Text>
        <View style={styles.aiLoading} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.homeCoral} />
          <Text style={[styles.aiQuiet, { color: colors.homeMuted }]}>Looking for this pin in the catalogue</Text>
        </View>
        {action('Continue without checking', 'Continue without checking', 'skipped')}
      </View>
    );
  }

  // 'off': no scan ran for this photo (e.g. it wasn't started), so say so
  // plainly rather than spin forever.
  if (status === 'off' || status === 'unavailable' || matches.length === 0) {
    const failed = status !== 'done';
    return (
      <View testID="catalogue-check" style={styles.checkStep}>
        <Text accessibilityRole="header" style={[styles.stepTitle, { color: colors.homeInk }]}>
          {failed ? 'We couldn’t check the catalogue' : 'No match in the catalogue'}
        </Text>
        <Text testID={failed ? 'ai-unavailable' : 'ai-no-match'} style={[styles.stepSub, { color: colors.homeMuted }]}>
          {failed
            ? 'The check isn’t available right now. You can still add the pin, and our team checks every one.'
            : 'We didn’t find this pin, so it may well be new. Add its details next.'}
        </Text>
        {action('Continue', 'Continue to the details', failed ? 'unavailable' : 'no_match', true)}
      </View>
    );
  }

  return (
    <View testID="catalogue-check" style={styles.checkStep}>
      <View style={styles.aiHead}>
        <Text accessibilityRole="header" style={[styles.stepTitle, { color: colors.homeInk }]}>Is it one of these?</Text>
        <Text style={[styles.aiTag, { color: colors.homeMuted }]}>AI suggestions</Text>
      </View>
      <Text style={[styles.stepSub, { color: colors.homeMuted }]}>
        If your pin is here, open it to add it to your collection or give it your photo.
      </Text>
      <View style={{ gap: spacing.sm }}>
        {matches.map(m => (
          <View key={m.pin.id} style={[styles.checkMatch, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <PinImage source={getPinImageSource(m.pin)} accessible={false} style={[styles.aiThumb, { backgroundColor: colors.homeAqua }]} contentFit="contain" />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.aiName, { color: colors.homeInk }]} numberOfLines={2}>{m.pin.title}</Text>
              <Text style={[styles.aiPct, { color: colors.homeMuted }]}>{Math.round(m.confidence)}% match</Text>
              <TouchableOpacity
                onPress={() => onOpen(m.pin)}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={`Yes, it’s ${m.pin.title}, ${Math.round(m.confidence)}% match. Open this pin`}
                style={[styles.checkYes, { borderColor: colors.homeCoral }]}
              >
                <Feather name="check" size={14} color={colors.homeCoralDeep} />
                <Text style={[styles.checkYesLabel, { color: colors.homeCoralDeep }]}>Yes, it{'’'}s this one</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))}
      </View>
      {action('No, it’s new', 'No, it’s new. Add its details', 'none_of_these', true)}
    </View>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function AddPinScreen() {
  const colors   = useColors();
  const insets   = useSafeAreaInsets();
  const router   = useRouter();
  const { session } = useAuth();
  // Every front photo goes to the clean-up and identification services (and
  // the submission is cleaned up server-side too), so a photo is only taken
  // in once the collector has agreed (#501).
  const consent = useAiPhotoConsent();
  const { pins, series, repository } = usePinCatalogue();
  const {
    frontUri: handoffUri, characters: handoffCharacters, name: handoffName,
    nameHint: rawNameHint, brandHint: rawBrandHint, setHint: rawSetHint,
  } = useLocalSearchParams<{
    frontUri?: string;
    characters?: string;
    name?: string;
    /** Scan guesses: filled in to start with (#301); a chip brings one back if changed (UX-011). */
    nameHint?: string;
    brandHint?: string;
    setHint?: string;
  }>();
  // The AI's guesses, from the scan screen's hand-off or this screen's own
  // scan of the photo: filled in to start with, a chip brings one back (#301).
  const [hints, setHints] = useState(() => ({
    name: scanHint(rawNameHint), brand: scanHint(rawBrandHint), set: scanHint(rawSetHint),
    characters: Boolean(handoffCharacters),
  }));
  const { name: nameHint, brand: brandHint, set: setHint } = hints;
  /** Something from the AI was filled in, so ask the collector to check it. */
  const filledFromScan = Boolean(nameHint || brandHint || setHint || hints.characters);

  const [step, setStep] = useState(0);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);

  // "Is it one of these?": the AI scan of the front photo.
  const [aiStatus, setAiStatus] = useState<AiStatus>('off');
  const [aiMatches, setAiMatches] = useState<AiMatch[]>([]);
  // How the collector got past the Check step (#622), for the admin.
  const [checkAnswer, setCheckAnswer] = useState<SubmissionCheckAnswer | null>(null);
  const aiRun = useRef(0);
  // A photo handed over by the scan screen was already identified there.
  const frontFromHandoff = useRef(false);

  // Photos: the front (required) and the back (optional, #257; only admins see it).
  const [front, setFront] = useState<PickedImage | null>(null);
  const [back, setBack] = useState<PickedImage | null>(null);
  // Cleaned-up preview of `front` from the server (Pixian + watermark).
  const [frontPreview, setFrontPreview] = useState<FrontPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const previewSeq = useRef(0);

  // Details
  const [proposedName,    setProposedName]    = useState('');
  const [brand,           setBrand]           = useState('');
  const [characterNames,  setCharacterNames]  = useState('');
  const [seriesName,      setSeriesName]      = useState('');
  const [releaseLocation, setReleaseLocation] = useState('');
  // "Other" picked on the park chips: shows a free-text field (#612).
  const [parkOther, setParkOther] = useState(false);
  const [releaseYear,     setReleaseYear]     = useState('');
  const [editionType,     setEditionType]     = useState<EditionValue>('unknown');
  const [editionSize,     setEditionSize]     = useState('');
  const [facNumber,       setFacNumber]       = useState('');
  const [sku,             setSku]             = useState('');
  const [notes,           setNotes]           = useState('');

  // Brand, characters, edition and the rest: optional, folded away.
  const [showMore, setShowMore] = useState(false);
  // Pins already in the catalogue whose title matches the typed name.
  const [duplicates, setDuplicates] = useState<CataloguePin[]>([]);

  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [done,   setDone]   = useState(false);

  const botPad = Platform.OS === 'web' ? 24 : insets.bottom + 16;

  // ── Scan handoff ─────────────────────────────────────────────────────────────
  // Arriving from the scan screen's "can't find it" link: carry the photo the
  // user already captured forward, and prefill characters the AI scan
  // recognised (editable — it's a guess, not a confirmed match).
  useEffect(() => {
    if (handoffUri && !front) {
      Image.getSize(
        handoffUri,
        (width, height) => {
          // Usually already agreed on the scan screen, so this doesn't ask twice.
          consent.ensure()
            .then(ok => (ok ? compressSubmissionImage(handoffUri, width, height) : null))
            .then(img => { if (img) { frontFromHandoff.current = true; setFront(img); } })
            .catch(() => {});
        },
        () => {
          // Handoff photo couldn't be read (e.g. a stale temp file) — fall
          // back to letting the user pick one on the front-photo step.
        },
      );
    }
    if (handoffCharacters && !characterNames) {
      setCharacterNames(handoffCharacters);
    }
    if (handoffName && !proposedName) {
      setProposedName(handoffName);
    }
    // #301: the scan's guesses start filled in (editable). Chips bring a
    // guess back if the collector clears or changes it.
    if (nameHint && !handoffName && !proposedName) setProposedName(nameHint);
    if (setHint && !seriesName) setSeriesName(setHint);
    if (brandHint && !brand) {
      setBrand(brandHint);
      setShowMore(true);
    }
    // Only ever consume the handoff once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Clean-up preview ────────────────────────────────────────────────────────
  // As soon as a photo is chosen, run it through the server's clean-up
  // (Pixian background removal + the PinHunt watermark) and show the result,
  // so the collector sees exactly what will appear in the catalogue before
  // submitting. If it fails, the raw photo is still submitted as before.
  useEffect(() => {
    if (!front || !session?.access_token) { setFrontPreview(null); return; }
    const seq = ++previewSeq.current;
    setFrontPreview(null);
    setPreviewing(true);
    fetch(`${API_BASE}/pin-submissions/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ frontImageBase64: front.base64, mimeType: 'image/jpeg' }),
    })
      .then(r => r.json().then(d => (r.ok ? d : null)))
      .then((d: { draftPath: string; previewBase64: string; cleaned: boolean; cleanupSkipped?: 'off' | 'failed' } | null) => {
        if (seq !== previewSeq.current || !d) return;
        setFrontPreview({
          uri: `data:image/jpeg;base64,${d.previewBase64}`, draftPath: d.draftPath,
          cleaned: d.cleaned, cleanupSkipped: d.cleanupSkipped,
        });
      })
      .catch(() => {})
      .finally(() => { if (seq === previewSeq.current) setPreviewing(false); });
  }, [front, session?.access_token]);

  // ── AI scan ──────────────────────────────────────────────────────────────────
  // Runs alongside the clean-up. Its guesses fill only empty fields, and any
  // failure (offline, timeout, daily cap) just hides the suggestions.
  useEffect(() => {
    setAiMatches([]);
    setCheckAnswer(null);
    if (!front || frontFromHandoff.current) { setAiStatus('off'); return; }
    const run = ++aiRun.current;
    setAiStatus('running');
    // A duplicate check, not a scan: always match (no several-pins stop).
    identifyPin(front.base64, 'image/jpeg', session?.access_token, { allowSeveralPins: true })
      .then(async ({ matches, imageInsights }) => {
        const resolved = (await Promise.all(matches.slice(0, 3).map(async m => {
          let pin = pins.find(p => p.id === m.pinId) ?? null;
          if (!pin && repository) pin = await repository.getPinById(m.pinId).catch(() => null);
          return pin ? { pin, confidence: m.confidence } : null;
        }))).filter((m): m is AiMatch => m !== null);
        if (run !== aiRun.current) return;
        setAiMatches(resolved);
        setAiStatus('done');

        const guess = {
          name: scanHint(imageInsights?.textOnPin ?? ''),
          brand: scanHint(imageInsights?.logos[0] ?? ''),
          set: scanHint(sharedCandidateSet(resolved.map(m => m.pin.collection)) ?? ''),
          characters: (imageInsights?.characters ?? []).join(', '),
        };
        // Keep earlier guesses where this scan has none.
        setHints(h => ({
          name: guess.name || h.name, brand: guess.brand || h.brand, set: guess.set || h.set,
          characters: h.characters || Boolean(guess.characters),
        }));
        setProposedName(v => v || guess.name);
        setBrand(v => v || guess.brand);
        setSeriesName(v => v || guess.set);
        setCharacterNames(v => v || guess.characters);
      })
      .catch(() => { if (run === aiRun.current) setAiStatus('unavailable'); });
    // Re-run only for a new photo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [front]);

  const previewStatus: PreviewStatus = !front ? 'none'
    : previewing ? 'processing'
    : frontPreview?.cleaned ? 'ready'
    : frontPreview?.cleanupSkipped === 'off' ? 'off'
    : 'failed';
  const shownFrontUri = frontPreview?.uri ?? front?.uri ?? null;

  // ── Already in the catalogue? ────────────────────────────────────────────────
  // A light check on the typed name, so a collector can spot a pin that's
  // already there before suggesting it again. Never blocks submitting.
  useEffect(() => {
    const name = proposedName.trim();
    if (name.length < MIN_DUPLICATE_QUERY) { setDuplicates([]); return; }
    let cancelled = false;
    const timer = setTimeout(() => {
      const search = repository
        ? repository.searchPinsPage(name, { limit: 3, offset: 0 }).then(r => r.pins)
        : Promise.resolve(localDuplicateCandidates(pins, name));
      search
        .then(found => { if (!cancelled) setDuplicates(found.slice(0, 3)); })
        .catch(() => { if (!cancelled) setDuplicates([]); });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [proposedName, repository, pins]);

  // Every set in the catalogue, not just the sets of loaded pins (#25).
  const [allSets, setAllSets] = useState<string[] | null>(null);
  useEffect(() => {
    if (!repository) return;
    let cancelled = false;
    repository.getAllSetNames()
      .then(names => { if (!cancelled) setAllSets(names); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [repository]);
  const setOptions = setSuggestions(allSets ?? series, seriesName);

  // ── Photo picker ─────────────────────────────────────────────────────────────
  const acceptFront = (img: PickedImage) => {
    frontFromHandoff.current = false;
    setFront(img);
  };
  // Ask before the camera or library opens (#501): "Not now" sends nothing.
  // Returns at once; the pick follows the answer.
  const pickFront = (source: 'camera' | 'library') => {
    void consent.ensure().then(ok => { if (ok) void openFrontPicker(source); });
  };
  const openFrontPicker = async (source: 'camera' | 'library') => {
    if (source === 'camera' && LIVE_CAMERA) { setCameraOpen(true); return; }
    const img = await pickSubmissionImage(source);
    if (img) acceptFront(img);
  };
  /** From the full-screen camera: already cropped to its frame. */
  const onCameraPhoto = (photo: ScanCameraPhoto) => {
    setCameraOpen(false);
    compressSubmissionImage(photo.uri, photo.width, photo.height)
      .then(acceptFront)
      .catch(() => Alert.alert('Could not read the photo', 'Please try again, or choose a photo.'));
  };
  const pickBack = async (source: 'camera' | 'library') => {
    const img = await pickSubmissionImage(source);
    if (img) setBack(img);
  };

  // ── Validation ──────────────────────────────────────────────────────────────
  const validate = (): boolean => {
    const errs: FormErrors = validateSubmissionFields({ proposedName, releaseYear, editionSize });
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  // ── Navigation ──────────────────────────────────────────────────────────────
  // A photo from the scan screen's "can't find it" was already checked
  // there, so it skips the Check step (#612).
  const skipCheck = frontFromHandoff.current;
  const goNext = () => {
    if (step === 0 && !front) {
      Alert.alert('Front photo required', 'Please add a front photo before continuing.');
      return;
    }
    if (step === 0 && previewing) return;
    setStep(step === 0 && !skipCheck ? CHECK_STEP : DETAILS_STEP);
  };
  const goBack = () => setStep(step === DETAILS_STEP && !skipCheck ? CHECK_STEP : 0);

  // ── Submit ──────────────────────────────────────────────────────────────────
  const handleSubmit = async () => {
    if (!session?.access_token) {
      Alert.alert('Sign in required', 'Please sign in to submit a pin.');
      return;
    }
    if (!front) {
      Alert.alert('Front photo required', 'Please add a front photo before submitting.');
      return;
    }
    if (!rightsConfirmed) return;
    if (!validate()) return;

    const characters = characterNames.trim()
      ? characterNames.split(',').map(s => s.trim()).filter(Boolean)
      : undefined;

    try {
      setSaving(true);

      const res = await fetch(`${API_BASE}/pin-submissions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          // Both optional: a photo alone is a valid submission (#393).
          proposedName:     proposedName.trim() || undefined,
          brand:            brand.trim() || undefined,
          seriesName:       seriesName.trim() || undefined,
          releaseLocation:  releaseLocation.trim() || undefined,
          releaseYear:      releaseYear.trim() ? parseInt(releaseYear, 10) : undefined,
          editionType,
          editionSize:      editionSize.trim() ? parseInt(editionSize, 10) : undefined,
          facNumber:        facNumber.trim() || undefined,
          sku:              sku.trim() || undefined,
          characterNames:   characters,
          // Submit the previewed (already cleaned) photo when there is one.
          ...(frontPreview
            ? { frontDraftPath: frontPreview.draftPath }
            : { frontImageBase64: front.base64 }),
          // Stored as taken, for the admin only (#257).
          ...(back ? { backImageBase64: back.base64 } : {}),
          notes:            notes.trim() || undefined,
          rightsConfirmed:  true,
          aiIdentification: aiStatus === 'done' || checkAnswer ? {
            ...(aiStatus === 'done' ? {
              matches: aiMatches.map(m => ({ pinId: m.pin.id, confidence: m.confidence })),
              suggested: { name: hints.name || undefined, brand: hints.brand || undefined, setName: hints.set || undefined },
            } : {}),
            ...(checkAnswer ? { contributorAnswer: checkAnswer } : {}),
          } : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not submit pin.');

      setDone(true);
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Could not submit pin. Try again.');
    } finally {
      setSaving(false);
    }
  };

  // ── Confirmation ────────────────────────────────────────────────────────────
  // Done leaves the flow. Arriving from a scan, going back would land on the
  // old scan result, so go Home instead (#350); otherwise return to where the
  // collector started (Search, the catalogue, My Submissions…).
  const finish = () => {
    if (handoffUri || !router.canGoBack()) router.replace('/(tabs)');
    else router.back();
  };

  if (done) {
    return (
      <>
        <Stack.Screen options={{ title: 'Pin Submitted', headerBackVisible: false }} />
        <View style={[styles.confirm, { backgroundColor: colors.homeBackground, paddingBottom: botPad }]}>
          {front && (
            <Image source={{ uri: shownFrontUri ?? front.uri }} style={styles.confirmThumb} resizeMode="cover" />
          )}
          <View style={[styles.confirmIcon, { backgroundColor: colors.homeCoral + '18' }]}>
            <Feather name="check-circle" size={48} color={colors.homeCoral} />
          </View>
          <Text style={[styles.confirmTitle, { color: colors.homeInk }]}>Pin Submitted!</Text>
          <Text style={[styles.confirmSub, { color: colors.homeMuted }]}>
            "{submissionDisplayName({ proposedName })}" has been submitted for review. We'll let you know once an admin has checked it — you can track its status under My Submissions.
          </Text>
          <TouchableOpacity
            onPress={finish}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.confirmBtn, { backgroundColor: colors.homeCoral, borderRadius: radius.md, shadowColor: colors.homeShadow }]}
          >
            <Text style={[styles.confirmBtnLabel, { color: colors.homeSurface }]}>Done</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => router.push('/my-submissions')}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.confirmOutlineBtn, { borderColor: colors.homeCoral, borderRadius: radius.md }]}
          >
            <Text style={[styles.confirmBtnLabel, { color: colors.homeCoral }]}>View My Submissions</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              setFront(null); setBack(null);
              setProposedName(''); setBrand(''); setCharacterNames('');
              setSeriesName(''); setReleaseLocation(''); setParkOther(false); setReleaseYear('');
              setEditionType('unknown'); setEditionSize('');
              setFacNumber(''); setSku(''); setNotes('');
              setRightsConfirmed(false); setAiStatus('off'); setAiMatches([]); setCheckAnswer(null);
              setHints({ name: '', brand: '', set: '', characters: false });
              setShowMore(false); setStep(0); setDone(false);
            }}
            activeOpacity={0.7}
            style={styles.confirmSecondary}
          >
            <Text style={[styles.confirmSecondaryLabel, { color: colors.homeMuted }]}>Add Another Pin</Text>
          </TouchableOpacity>
        </View>
      </>
    );
  }

  // ── Text input helper ───────────────────────────────────────────────────────
  const inp = (
    value: string,
    onChange: (v: string) => void,
    placeholder: string,
    opts?: { keyboardType?: 'default' | 'numeric'; multiline?: boolean; errKey?: keyof FormErrors },
  ) => (
    <>
      <TextInput
        value={value}
        onChangeText={v => {
          onChange(v);
          if (opts?.errKey) setErrors(e => ({ ...e, [opts.errKey!]: undefined }));
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.homeMuted}
        keyboardType={opts?.keyboardType ?? 'default'}
        multiline={opts?.multiline}
        style={[
          styles.input,
          opts?.multiline && { height: 88, textAlignVertical: 'top' },
          {
            color: colors.homeInk,
            borderColor: opts?.errKey && errors[opts.errKey] ? colors.destructive : colors.homeLine,
            backgroundColor: colors.homeSurface,
            borderRadius: radius.sm,
          },
        ]}
      />
      {opts?.errKey && errors[opts.errKey] && (
        <Text style={[styles.fieldError, { color: colors.destructive }]}>{errors[opts.errKey]}</Text>
      )}
    </>
  );

  /** "From your scan: …" — tap to use the scan's guess for this field. */
  const scanChip = (hint: string, current: string, label: string, onUse: () => void) =>
    hint && current.trim() !== hint ? (
      <TouchableOpacity
        onPress={onUse}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={`Use ${label} from your scan: ${hint}`}
        style={[styles.scanChip, { backgroundColor: colors.homeCoral + '14', borderColor: colors.homeCoral + '55' }]}
      >
        <Feather name="camera" size={12} color={colors.homeCoral} />
        <Text style={[styles.editionBtnLabel, { color: colors.homeInk, flexShrink: 1 }]} numberOfLines={1}>
          From your scan: {hint}
        </Text>
      </TouchableOpacity>
    ) : null;

  const field = (label: string, required: boolean, input: React.ReactNode) => (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.homeMuted }]}>
        {label}{required ? <Text style={{ color: colors.destructive }}> *</Text> : null}
      </Text>
      {input}
    </View>
  );

  // ── Details: name required; set and year optional; the rest folded away ────
  const renderDetails = () => (
    <View style={{ gap: spacing.md + 2 }}>
      {front && (
        <View style={styles.detailsHead}>
          <Image source={{ uri: shownFrontUri ?? front.uri }} style={[styles.detailsThumb, { borderRadius: radius.md }]} resizeMode="cover" />
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={[styles.stepTitle, { color: colors.homeInk }]}>About this pin</Text>
            <Text style={[styles.stepSub, { color: colors.homeMuted }]}>Give it a name, then add anything else you know.</Text>
          </View>
        </View>
      )}

      {filledFromScan && (
        <View
          testID="scan-prefill-note"
          style={[styles.scanNote, { backgroundColor: colors.homeCoral + '14', borderColor: colors.homeCoral + '55' }]}
        >
          <Feather name="camera" size={14} color={colors.homeCoral} />
          <Text style={[styles.scanNoteText, { color: colors.homeInk }]}>
            Suggested from your photo. Check it before you submit.
          </Text>
        </View>
      )}

      {field('Pin name', true, (
        <>
          {inp(proposedName, setProposedName, 'e.g. Dumbo Blue Sky', { errKey: 'proposedName' })}
          {scanChip(nameHint, proposedName, 'name', () => setProposedName(nameHint))}
        </>
      ))}

      {duplicates.length > 0 && (
        <View
          style={[styles.dupeCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          accessibilityLabel="Already in the catalogue?"
        >
          <Text style={[styles.dupeTitle, { color: colors.homeInk }]}>Already in the catalogue?</Text>
          {duplicates.map(p => (
            <TouchableOpacity
              key={p.id}
              onPress={() => router.push({ pathname: '/pin/[id]', params: { id: p.id } })}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={`${p.title}. Open pin details`}
              style={styles.dupeRow}
            >
              <PinImage source={getPinImageSource(p)} style={[styles.dupeThumb, { backgroundColor: colors.homeAqua }]} contentFit="contain" />
              <View style={{ flex: 1 }}>
                <Text style={[styles.dupeName, { color: colors.homeInk }]} numberOfLines={1}>{p.title}</Text>
                {p.collection ? <Text style={[styles.dupeSet, { color: colors.homeMuted }]} numberOfLines={1}>{p.collection}</Text> : null}
              </View>
              <Feather name="chevron-right" size={16} color={colors.homeMuted} />
            </TouchableOpacity>
          ))}
          <Text style={[styles.dupeNote, { color: colors.homeMuted }]}>Not one of these? Carry on below.</Text>
        </View>
      )}

      {field('Park', false, (
        <>
          <View style={styles.chipRow} accessibilityRole="radiogroup">
            {[...PARKS, OTHER_PARK].map(name => {
              const active = parkChoice(releaseLocation, parkOther) === name;
              return (
                <TouchableOpacity
                  key={name}
                  onPress={() => {
                    if (name === OTHER_PARK) {
                      setParkOther(true);
                      if (parkChoice(releaseLocation) !== OTHER_PARK) setReleaseLocation('');
                    } else {
                      setParkOther(false);
                      setReleaseLocation(active ? '' : name);
                    }
                  }}
                  activeOpacity={0.8}
                  accessibilityRole="radio"
                  accessibilityLabel={name}
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.editionBtn,
                    {
                      backgroundColor: active ? colors.homeCoral + '18' : colors.homeSurface,
                      borderColor: active ? colors.homeCoral : colors.homeLine,
                    },
                  ]}
                >
                  <Text style={[styles.editionBtnLabel, { color: active ? colors.homeCoralDeep : colors.homeMuted }]}>{name}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {parkChoice(releaseLocation, parkOther) === OTHER_PARK && inp(releaseLocation, setReleaseLocation, 'Where was it released? e.g. Disney Store UK')}
        </>
      ))}

      {field('Set or collection', false, (
        <>
          {inp(seriesName, setSeriesName, 'e.g. Park Icons')}
          {scanChip(setHint, seriesName, 'set', () => setSeriesName(setHint))}
          {setOptions.length > 0 && (
            <View style={styles.chipRow}>
              {setOptions.map(name => (
                <TouchableOpacity
                  key={name}
                  onPress={() => setSeriesName(name)}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={`Use set ${name}`}
                  style={[styles.editionBtn, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
                >
                  <Text style={[styles.editionBtnLabel, { color: colors.homeInk }]}>{name}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </>
      ))}

      {field('Release year', false, inp(releaseYear, setReleaseYear, 'e.g. 2024', { keyboardType: 'numeric', errKey: 'releaseYear' }))}

      {/* Always in view: a scan hands over the characters it recognised. */}
      {field('Characters (comma-separated)', false, inp(characterNames, setCharacterNames, 'e.g. Mickey, Minnie, Goofy'))}

      <TouchableOpacity
        onPress={() => setShowMore(m => !m)}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel="More details (optional)"
        accessibilityState={{ expanded: showMore }}
        style={styles.moreToggle}
      >
        <Text style={[styles.moreLabel, { color: colors.homeInk }]}>More details (optional)</Text>
        <Feather name={showMore ? 'chevron-up' : 'chevron-down'} size={16} color={colors.homeMuted} />
      </TouchableOpacity>

      {showMore && (
        <View style={{ gap: spacing.md + 2 }}>
          {field('Brand or source', false, (
            <>
              {inp(brand, setBrand, 'e.g. Disney Parks, Loungefly')}
              {scanChip(brandHint, brand, 'brand', () => setBrand(brandHint))}
            </>
          ))}
          {field('Edition type', false, (
            <View style={styles.editionGrid}>
              {EDITION_TYPES.map(e => {
                const active = editionType === e.value;
                return (
                  <TouchableOpacity
                    key={e.value}
                    onPress={() => setEditionType(e.value)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={e.label}
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.editionBtn,
                      {
                        backgroundColor: active ? colors.homeCoral + '18' : colors.homeSurface,
                        borderColor: active ? colors.homeCoral : colors.homeLine,
                      },
                    ]}
                  >
                    <Text style={[styles.editionBtnLabel, { color: active ? colors.homeCoral : colors.homeMuted }]}>
                      {e.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ))}
          {field('Edition size', false, inp(editionSize, setEditionSize, 'e.g. 2500', { keyboardType: 'numeric', errKey: 'editionSize' }))}
          {field('FAC number', false, inp(facNumber, setFacNumber, 'e.g. 24-FAC-12345'))}
          {field('SKU / product number', false, inp(sku, setSku, 'e.g. 400041234567'))}
          {field('Notes', false, inp(notes, setNotes, 'Any additional details…', { multiline: true }))}
        </View>
      )}
    </View>
  );

  const rights = <RightsCheck checked={rightsConfirmed} onToggle={() => setRightsConfirmed(c => !c)} colors={colors} />;

  const stepContent = [
    <View key="front" style={{ gap: spacing.lg }}>
      <PhotoStep
        title="Photograph your pin"
        subtitle="Just the front is needed. Our team checks every pin before it goes live."
        uri={shownFrontUri}
        status={previewStatus}
        onCamera={() => pickFront('camera')}
        onLibrary={() => pickFront('library')}
        colors={colors}
      />
      {front && rights}
      <BackPhotoCard
        uri={back?.uri ?? null}
        onCamera={() => pickBack('camera')}
        onLibrary={() => pickBack('library')}
        onRemove={() => setBack(null)}
        colors={colors}
      />
    </View>,
    <CatalogueCheck
      key="check"
      status={aiStatus}
      matches={aiMatches}
      onOpen={pin => router.push({ pathname: '/pin/[id]', params: { id: pin.id } })}
      onNew={answer => { setCheckAnswer(answer); setStep(DETAILS_STEP); }}
      colors={colors}
    />,
    <View key="details" style={{ gap: spacing.lg }}>
      {renderDetails()}
      {rights}
    </View>,
  ][step];

  const canSubmit = Boolean(front) && rightsConfirmed && !previewing;
  const submitButton = saving ? (
    <View style={[styles.navBtn, styles.navBtnPrimary]}>
      <ActivityIndicator color={colors.homeCoral} />
    </View>
  ) : (
    <TouchableOpacity
      onPress={handleSubmit}
      disabled={!canSubmit}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel="Submit for review"
      accessibilityState={{ disabled: !canSubmit }}
      style={[styles.navBtn, styles.navBtnPrimary, { backgroundColor: colors.homeCoral, opacity: canSubmit ? 1 : 0.45 }]}
    >
      <Feather name="send" size={16} color={colors.homeSurface} />
      <Text style={[styles.navBtnLabel, { color: colors.homeSurface }]}>Submit pin</Text>
    </TouchableOpacity>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Add a pin' }} />
      {LIVE_CAMERA && (
        <FullScreenCamera
          visible={cameraOpen}
          onClose={() => setCameraOpen(false)}
          onCapture={onCameraPhoto}
          onError={() => Alert.alert('Could not take the photo', 'Please try again, or choose a photo.')}
          onLibrary={() => { void pickFront('library'); }}
          coach="Front of the pin, fill the frame"
        />
      )}
      {/* Scrolls the focused field above the keyboard (UX-011). */}
      <KeyboardAwareScrollViewCompat
        style={{ flex: 1, backgroundColor: colors.homeBackground }}
        contentContainerStyle={[styles.scroll, styles.scrollWide, { paddingBottom: botPad }]}
        bottomOffset={24}
        showsVerticalScrollIndicator={false}
      >
          <StepIndicator current={step} colors={colors} />

          {stepContent}

          <View style={styles.navRow}>
            {step > 0 && (
              <TouchableOpacity
                onPress={goBack}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel="Back"
                style={[styles.navBtn, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
              >
                <Feather name="arrow-left" size={16} color={colors.homeInk} />
                <Text style={[styles.navBtnLabel, { color: colors.homeInk }]}>Back</Text>
              </TouchableOpacity>
            )}
            {step === 0 && (
              <TouchableOpacity
                onPress={goNext}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={skipCheck ? 'Add details' : 'Check the catalogue'}
                style={[styles.navBtn, styles.navBtnPrimary, { backgroundColor: colors.homeCoral }]}
              >
                <Text style={[styles.navBtnLabel, { color: colors.homeSurface }]}>{skipCheck ? 'Add details' : 'Check the catalogue'}</Text>
                <Feather name="arrow-right" size={16} color={colors.homeSurface} />
              </TouchableOpacity>
            )}
            {step === DETAILS_STEP && submitButton}
          </View>
          {step === DETAILS_STEP && front && !rightsConfirmed && (
            <Text testID="rights-needed" style={[styles.submitHint, { color: colors.homeMuted }]}>
              Tick the photo confirmation to submit.
            </Text>
          )}
      </KeyboardAwareScrollViewCompat>
      {consent.sheet}
    </>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Back photo card (#257)
  backCard: { marginTop: spacing.lg, borderWidth: 1, borderRadius: radius.lg, padding: spacing.md, gap: spacing.md },
  backRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  backThumb: { width: 64, height: 64, borderRadius: radius.sm },
  backThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  backCopy: { flex: 1, minWidth: 0 },
  backTitle: { fontSize: 14.5, fontFamily: 'Inter_700Bold' },
  backBody: { fontSize: 12.5, lineHeight: 17, fontFamily: 'Inter_500Medium', marginTop: 2 },
  backActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: spacing.md, borderWidth: 1, borderRadius: radius.pill },
  backBtnLabel: { fontSize: 13.5, fontFamily: 'Inter_600SemiBold' },
  processingOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 12 },
  processingText:    { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  previewNote:       { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18, textAlign: 'center' },
  scanNote:          { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 10 },
  scanNoteText:      { flex: 1, fontSize: 13, fontFamily: 'Inter_500Medium', lineHeight: 18 },
  cleanupNotice:     { flexDirection: 'row', gap: 10, alignSelf: 'stretch', borderWidth: 1, borderRadius: radius.md, padding: 12 },
  cleanupIcon:       { marginTop: 1 },
  cleanupCopy:       { flex: 1, gap: 2 },
  cleanupTitle:      { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  cleanupBody:       { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  scroll: { padding: spacing.lg, gap: spacing.xl },
  // Desktop browsers (contributor website, #398): a readable form width.
  scrollWide: { width: '100%', maxWidth: 640, alignSelf: 'center' },

  // Step indicator
  stepRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.xs },
  stepItem: { alignItems: 'center', gap: spacing.xs },
  stepDot: {
    width: 24, height: 24, borderRadius: 12, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center',
  },
  stepNum: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  stepLabel: { fontSize: 10, fontFamily: 'Inter_500Medium', maxWidth: 52, textAlign: 'center' },
  stepLine: { flex: 1, height: 1.5, marginBottom: spacing.lg },

  // Photo step
  photoStep: { gap: spacing.xl - 2 },
  stepTitle: { fontSize: 20, fontFamily: 'Inter_700Bold' },
  stepSub: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  photoBox: {
    alignSelf: 'center', width: 260, height: 220,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2, borderStyle: 'dashed', gap: spacing.md, borderRadius: radius.xl,
  },
  photoBoxHint: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  previewWrap: { alignItems: 'center', gap: spacing.sm + 2 },
  previewFrame: { alignSelf: 'stretch' },
  preview: { width: '100%', height: 280, borderRadius: radius.md },
  retakeBtn: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm - 2,
    paddingHorizontal: spacing.md + 2, paddingVertical: spacing.sm, borderWidth: 1, borderRadius: radius.sm - 2,
  },
  retakeBtnLabel: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  photoActions: { gap: spacing.sm + 2 },
  photoBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: spacing.sm, paddingVertical: spacing.lg - 2, borderWidth: 1, borderRadius: radius.md,
  },
  photoBtnLabel: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },

  // Details
  field: { gap: spacing.xs + 3 },
  fieldLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.4 },
  fieldError: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  input: {
    borderWidth: 1, paddingHorizontal: spacing.md, paddingVertical: spacing.sm + 3,
    fontSize: 14, fontFamily: 'Inter_400Regular',
  },
  editionGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  editionBtn: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderWidth: 1, borderRadius: radius.sm - 2 },
  editionBtnLabel: { fontSize: 12, fontFamily: 'Inter_500Medium' },

  // Image rights + AI suggestions (#394)
  rights: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, minHeight: 44 },
  rightsBox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  rightsText: { flex: 1, fontSize: 13.5, lineHeight: 19, fontFamily: 'Inter_500Medium' },
  aiHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  aiTag: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  aiLoading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  aiThumb: { width: 64, height: 64, borderRadius: radius.sm },
  aiName: { fontSize: 14, lineHeight: 18, fontFamily: 'Inter_600SemiBold' },
  // Check step (#612)
  checkStep: { gap: spacing.md },
  checkMatch: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderRadius: radius.md, padding: spacing.sm + 2 },
  checkYes: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 44, marginTop: 6, paddingHorizontal: spacing.md, borderWidth: 1.5, borderRadius: radius.pill },
  checkYesLabel: { fontSize: 13.5, fontFamily: 'Inter_600SemiBold' },
  checkBtn: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg, borderWidth: 1, borderRadius: radius.md },
  aiPct: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  aiQuiet: { fontSize: 12.5, lineHeight: 17, fontFamily: 'Inter_400Regular' },
  submitHint: { fontSize: 12.5, fontFamily: 'Inter_400Regular', textAlign: 'center', marginTop: -spacing.md },

  // Details
  detailsHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  detailsThumb: { width: 72, height: 72 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  scanChip: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: spacing.xs + 2, maxWidth: '100%',
    marginTop: spacing.xs, minHeight: 36, paddingHorizontal: spacing.md, borderWidth: 1, borderRadius: radius.sm - 2,
  },
  dupeCard: { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  dupeTitle: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  dupeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  dupeThumb: { width: 44, height: 44, borderRadius: radius.sm },
  dupeName: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  dupeSet: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  dupeNote: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  moreToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  moreLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },

  // Nav
  navRow: { flexDirection: 'row', gap: spacing.sm + 2, marginTop: spacing.xs },
  navBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'center', gap: spacing.sm - 2, paddingVertical: spacing.lg - 2, borderWidth: 1, borderRadius: radius.md,
  },
  navBtnPrimary: { borderWidth: 0 },
  navBtnLabel: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },


  // Confirmation
  confirm: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, gap: spacing.lg },
  confirmThumb: { width: 120, height: 120, borderRadius: radius.xl, marginBottom: spacing.xs },
  confirmIcon: { width: 90, height: 90, borderRadius: 45, alignItems: 'center', justifyContent: 'center' },
  confirmTitle: { fontSize: 24, fontFamily: 'Inter_700Bold', textAlign: 'center' },
  confirmSub: { fontSize: 15, fontFamily: 'Inter_400Regular', textAlign: 'center', lineHeight: 22, maxWidth: 320 },
  confirmBtn: { width: '100%', paddingVertical: spacing.lg - 2, alignItems: 'center' },
  confirmOutlineBtn: { width: '100%', paddingVertical: spacing.lg - 2, alignItems: 'center', borderWidth: 1.5 },
  confirmBtnLabel: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  confirmSecondary: { paddingVertical: spacing.md },
  confirmSecondaryLabel: { fontSize: 14, fontFamily: 'Inter_400Regular' },
});
