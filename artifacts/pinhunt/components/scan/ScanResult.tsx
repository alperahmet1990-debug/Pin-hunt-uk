/**
 * ScanResult — the single-answer scan result (UX-005, #112): the collector's
 * photo beside the best match (labelled "Your photo" / "Our match", #298),
 * the pin's name and set, then "That's it" and "Not it", and "View pin details"
 * (also the match picture) for a look at the pin without adding it.
 * "Not it" rejects that pin: it leaves the comparison and "That's it" goes
 * until the collector taps one of the other candidates in the strip (#299),
 * or "None of these". Confidence %, AI reasoning and
 * "what we saw" are scan internals: only admins see them, behind
 * "Scan details" (D-07).
 * When the match has no catalogue photo yet, "Add your photo" offers the
 * collector's photo for it (the contribution flow, reviewed before it goes live).
 */
import React, { useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { CataloguePin } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { Button } from '@/components/ui/Button';
import { PinImage } from '@/components/ui/PinImage';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useCollection } from '@/context/CollectionContext';
import { getPinImageSource } from '@/utils/pinImage';
import type { ImageInsights, ScanTiming } from '@/utils/identifyPin';
import { radius, spacing } from '@/constants/theme';
import { alternatives, awaitingPick, initialResult, notIt, promote, resultHeading } from './scanResultState';

export interface ScanCandidate {
  pin: CataloguePin;
  confidence: number;
  reasoning: string;
}

interface ScanResultProps {
  photoUri: string;
  candidates: ScanCandidate[];
  insights: ImageInsights | null;
  /** Admins (and the app creator) can expand the scan details. */
  showDetails: boolean;
  /** How long this scan took, shown in the admin scan details. */
  timing?: ScanTiming | null;
  /** "That's it": add this pin (QuickAddSheet), staying on the scan. */
  onConfirm: (pin: CataloguePin) => void;
  /** Tap the matched pin's picture: Pin detail. */
  onOpenPin: (pin: CataloguePin) => void;
  /** "Add your photo": shown when the match has no catalogue photo. */
  onAddPhoto?: (pin: CataloguePin) => void;
  /** "None of these": the recovery options. */
  onNoneOfThese: () => void;
  /** Hide "None of these" once recovery is showing. */
  recoveryOpen?: boolean;
  /** The server's picture check didn't confirm any of them: ask rather than assert. */
  notSure?: boolean;
}

const GAP = spacing.md;
const STRIP_TILE = 88;

export function ScanResult({ photoUri, candidates, insights, showDetails, timing, onConfirm, onOpenPin, onAddPhoto, onNoneOfThese, recoveryOpen, notSure = false }: ScanResultProps) {
  const colors = useColors();
  const { getEntry } = useCollection();
  const { width } = useWindowDimensions();
  const [state, setState] = useState(() => initialResult(candidates, notSure));
  const [detailsOpen, setDetailsOpen] = useState(false);
  const panel = Math.floor((width - spacing.lg * 2 - GAP) / 2);
  const best = candidates[state.best];
  const others = alternatives(state, candidates.length);
  const picking = awaitingPick(state);
  const entry = picking ? undefined : getEntry(best.pin.id);
  const entryStatus = entry && entry.status !== 'none' ? entry.status : undefined;
  const entryQty = Math.max(1, entry?.quantity ?? 1);

  // "Not it" with nothing else to compare: go straight to the options
  // rather than making the collector tap "None of these" too.
  const handleNotIt = () => {
    const next = notIt(state);
    setState(next);
    if (alternatives(next, candidates.length).length === 0) onNoneOfThese();
  };

  return (
    <View style={styles.root}>
      <Text accessibilityRole="header" style={[styles.heading, { color: colors.homeInk }]}>
        {resultHeading(candidates, state, notSure)}
      </Text>

      <View style={styles.compare}>
        <View style={{ width: panel }}>
          <Image
            source={{ uri: photoUri }}
            style={[styles.panelImage, { width: panel, height: panel, backgroundColor: colors.homeAqua }]}
            accessibilityLabel="Your photo"
          />
          <Text style={[styles.panelLabel, { color: colors.homeMuted }]}>Your photo</Text>
        </View>
        {picking ? (
          // The rejected pin leaves the comparison until another is picked.
          <View style={{ width: panel }} testID="scan-match-empty">
            <View style={[styles.panelImage, styles.emptyPanel, { width: panel, height: panel, borderColor: colors.homeMuted + '80' }]}>
              <Feather name={others.length > 0 ? 'arrow-down' : 'search'} size={22} color={colors.homeMuted} />
              <Text style={[styles.emptyText, { color: colors.homeMuted }]}>
                {others.length > 0 ? 'Tap a pin below to compare' : recoveryOpen ? 'See the options below' : 'Try None of these'}
              </Text>
            </View>
            <Text style={[styles.panelLabel, { color: colors.homeMuted }]}>Our match</Text>
          </View>
        ) : (
        <TouchableOpacity
          style={{ width: panel }}
          onPress={() => onOpenPin(best.pin)}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={`${best.pin.title}. Open pin details`}
        >
          <PinImage
            source={getPinImageSource(best.pin)}
            style={[styles.panelImage, { width: panel, height: panel, backgroundColor: colors.homeAqua }]}
            contentFit="contain"
          />
          {/* Says the picture opens the pin, not just shows it. */}
          <View style={[styles.openBadge, { backgroundColor: colors.homeSurface + 'E6' }]} pointerEvents="none">
            <Feather name="maximize-2" size={14} color={colors.homeInk} />
          </View>
          <Text style={[styles.panelLabel, { color: colors.homeMuted }]}>Our match</Text>
        </TouchableOpacity>
        )}
      </View>

      {!picking && (
        <>
          <View style={styles.identity}>
            <Text style={[styles.title, { color: colors.homeInk }]} numberOfLines={2}>{best.pin.title}</Text>
            {best.pin.collection ? (
              <Text style={[styles.set, { color: colors.homeMuted }]} numberOfLines={1}>{best.pin.collection}</Text>
            ) : null}
            {entryStatus && (
              <View style={styles.status} testID="scan-match-status">
                <StatusBadge status={entryStatus} />
                {entryStatus === 'owned' && entryQty > 1 && (
                  <Text style={[styles.set, { color: colors.homeMuted }]}>You own {entryQty}</Text>
                )}
              </View>
            )}
          </View>

          <View style={styles.actions}>
            <Button label="Not it" icon="x" variant="secondary" onPress={handleNotIt} style={styles.actionHalf} />
            <Button label="That's it" icon="check" onPress={() => onConfirm(best.pin)} style={styles.actionHalf} />
          </View>

          {/* Look before (or instead of) adding: the full Pin detail, result kept on return. */}
          <Button
            label="View pin details"
            icon="info"
            trailingIcon="chevron-right"
            variant="text"
            fullWidth
            onPress={() => onOpenPin(best.pin)}
            testID="scan-view-details"
          />

          {onAddPhoto && !best.pin.imageUrl && (
            <View
              testID="scan-add-photo"
              style={[styles.addPhoto, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
            >
              <Text style={[styles.addPhotoText, { color: colors.homeMuted }]}>
                We don&apos;t have a photo of this pin yet. Is it yours? Add your photo for everyone.
              </Text>
              <Button label="Add your photo" icon="camera" variant="secondary" onPress={() => onAddPhoto(best.pin)} />
            </View>
          )}
        </>
      )}

      {state.showAlternatives && (
        <View style={styles.alternatives}>
          {others.length > 0 && (
            <>
              {/* While picking, the main heading already asks. */}
              {!picking && (
                <Text style={[styles.altHeading, { color: colors.homeMuted }]}>
                  {others.length === 1 ? 'Or is it this one?' : 'Or is it one of these?'}
                </Text>
              )}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
                {others.map(i => {
                  const c = candidates[i];
                  return (
                    <TouchableOpacity
                      key={`${c.pin.id}-${i}`}
                      onPress={() => setState(s => promote(s, i, candidates.length))}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityLabel={`Compare ${c.pin.title}`}
                      style={{ width: STRIP_TILE }}
                    >
                      <PinImage
                        source={getPinImageSource(c.pin)}
                        style={[styles.stripImage, { backgroundColor: colors.homeAqua }]}
                        contentFit="contain"
                      />
                      <Text numberOfLines={2} style={[styles.stripTitle, { color: colors.homeInk }]}>{c.pin.title}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </>
          )}
          {!recoveryOpen && (
            // A real button, not a text link: it's the way out when the match is wrong.
            <Button
              variant="secondary"
              icon="search"
              label="None of these"
              subtitle="Search by name or add the pin"
              accessibilityLabel="None of these"
              accessibilityHint="Search by name, retake the photo or add the pin"
              onPress={onNoneOfThese}
              style={styles.noneBtn}
            />
          )}
        </View>
      )}

      {showDetails && (
        <View style={[styles.details, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}>
          <TouchableOpacity
            onPress={() => setDetailsOpen(o => !o)}
            accessibilityRole="button"
            accessibilityState={{ expanded: detailsOpen }}
            style={styles.detailsToggle}
          >
            <Feather name="sliders" size={14} color={colors.homeMuted} />
            <Text style={[styles.detailsTitle, { color: colors.homeInk }]}>Scan details (admin)</Text>
            <Feather name={detailsOpen ? 'chevron-up' : 'chevron-down'} size={16} color={colors.homeMuted} />
          </TouchableOpacity>
          {detailsOpen && (
            <View style={styles.detailsBody}>
              {timing && <TimingLines timing={timing} colors={colors} />}
              {candidates.map((c, i) => (
                <View key={`${c.pin.id}-${i}`} style={styles.detailRow}>
                  <Text style={[styles.detailLabel, { color: colors.homeInk }]} numberOfLines={1}>
                    {i + 1}. {c.pin.title} · {c.confidence}%
                  </Text>
                  {c.reasoning ? (
                    <Text style={[styles.detailText, { color: colors.homeMuted }]}>{c.reasoning}</Text>
                  ) : null}
                </View>
              ))}
              {insights && <InsightLines insights={insights} colors={colors} />}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

/** Server stages in the order they run, in plain words. */
const STAGE_LABELS: Array<[string, string]> = [
  ['auth', 'Sign-in check'],
  ['describe', 'Describe photo (AI)'],
  ['visionWait', 'Google Vision wait'],
  ['lookalikes', 'Picture search wait'],
  ['candidates', 'Catalogue search'],
  ['rank', 'Rank matches (AI)'],
  ['siblings', 'Same-set lookup'],
  ['references', 'Reference lookup'],
  ['download', 'Download photos'],
  ['verify', 'Compare photos (AI)'],
];

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function TimingLines({ timing, colors }: { timing: ScanTiming; colors: ReturnType<typeof useColors> }) {
  const rows: Array<[string, string]> = [];
  if (timing.prepareMs !== null) rows.push(['Shrink photo', formatSeconds(timing.prepareMs)]);
  rows.push(['Request, all in', formatSeconds(timing.requestMs)]);
  const server = timing.server;
  if (server) {
    for (const [key, label] of STAGE_LABELS) {
      if (typeof server[key] === 'number') rows.push([label, formatSeconds(server[key])]);
    }
    if (typeof server.total === 'number') {
      rows.push(['Server total', formatSeconds(server.total)]);
      rows.push(['Upload, network, pin lookup', formatSeconds(Math.max(0, timing.requestMs - server.total - (server.auth ?? 0)))]);
    }
  }
  const total = timing.requestMs + (timing.prepareMs ?? 0);
  return (
    <View style={styles.insights} testID="scan-timing">
      <Text style={[styles.detailLabel, { color: colors.homeInk }]}>
        How long it took: {formatSeconds(total)}{timing.cached ? ' (same photo, earlier answer)' : ''}
      </Text>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.insightRow}>
          <Text style={[styles.insightLabel, styles.timingLabel, { color: colors.homeMuted }]}>{label}</Text>
          <Text style={[styles.detailText, styles.insightValue, { color: colors.homeInk }]}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

function InsightLines({ insights, colors }: { insights: ImageInsights; colors: ReturnType<typeof useColors> }) {
  const rows: Array<[string, string]> = [];
  if (insights.textOnPin) rows.push(['Text on pin', `“${insights.textOnPin}”`]);
  if (insights.characters.length) rows.push(['Characters', insights.characters.join(', ')]);
  if (insights.logos.length) rows.push(['Logos', insights.logos.join(', ')]);
  if (insights.keywords.length) rows.push(['Looks like', insights.keywords.join(', ')]);
  if (insights.webGuesses.length) rows.push(['Web matches', insights.webGuesses.join(', ')]);
  if (rows.length === 0) return null;
  return (
    <View style={styles.insights}>
      <Text style={[styles.detailLabel, { color: colors.homeInk }]}>What the scan saw</Text>
      {rows.map(([label, value]) => (
        <View key={label} style={styles.insightRow}>
          <Text style={[styles.insightLabel, { color: colors.homeMuted }]}>{label}</Text>
          <Text style={[styles.detailText, styles.insightValue, { color: colors.homeInk }]}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingHorizontal: spacing.lg, gap: spacing.md },
  heading: { fontSize: 18, fontFamily: 'Inter_700Bold' },
  compare: { flexDirection: 'row', gap: GAP },
  panelImage: { borderRadius: radius.lg },
  emptyPanel: { borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', gap: 6, padding: spacing.sm },
  emptyText: { fontSize: 12, lineHeight: 16, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
  openBadge: {
    position: 'absolute', top: spacing.sm, right: spacing.sm, width: 28, height: 28,
    borderRadius: 14, alignItems: 'center', justifyContent: 'center',
  },
  panelLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold', textAlign: 'center', marginTop: 6 },
  identity: { gap: 2 },
  title: { fontSize: 17, lineHeight: 22, fontFamily: 'Inter_700Bold' },
  set: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xs },
  actions: { flexDirection: 'row', gap: GAP },
  actionHalf: { flex: 1 },
  addPhoto: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm, alignItems: 'center' },
  addPhotoText: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18, textAlign: 'center' },
  alternatives: { gap: spacing.sm },
  noneBtn: { marginTop: spacing.xs },
  altHeading: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  strip: { gap: spacing.sm, paddingRight: spacing.lg },
  stripImage: { width: STRIP_TILE, height: STRIP_TILE, borderRadius: radius.md },
  stripTitle: { fontSize: 11, lineHeight: 14, fontFamily: 'Inter_600SemiBold', marginTop: 4 },
  details: { borderWidth: 1, borderRadius: radius.lg, overflow: 'hidden' },
  detailsToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md },
  detailsTitle: { flex: 1, fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  detailsBody: { paddingHorizontal: spacing.md, paddingBottom: spacing.md, gap: spacing.sm },
  detailRow: { gap: 2 },
  detailLabel: { fontSize: 12.5, fontFamily: 'Inter_600SemiBold' },
  detailText: { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular' },
  insights: { gap: 4, marginTop: spacing.xs },
  insightRow: { flexDirection: 'row', gap: spacing.sm },
  insightLabel: { width: 82, fontSize: 12, fontFamily: 'Inter_500Medium' },
  insightValue: { flex: 1 },
  timingLabel: { width: 150 },
});
