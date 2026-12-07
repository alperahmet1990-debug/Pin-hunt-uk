/**
 * Full-screen search for the catalogue (#987), opened by tapping the search
 * box on Browse Catalogue / Add from catalogue.
 *
 * Before typing: recent searches (kept on the device, clearable).
 * While typing: up to 3 Sets ("You have X of Y"), 3 Characters and 5 Pins,
 * under headings (utils/catalogueSearchSuggestions), then "See all N pins".
 *
 * The typed words drive the Browse screen's own search as they change, so the
 * pins and their total here are the list's: "See all" (or the keyboard's
 * Search key) just closes this with the search kept. Tapping a set applies
 * the Set filter instead; a character searches for that character; a pin
 * opens it. Cancel puts back the search there was before opening.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import type { CatalogueBrowsePin, CataloguePin } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useOwnedPins } from '@/hooks/useOwnedPins';
import { PinImage } from '@/components/ui/PinImage';
import { getPinImageSource } from '@/utils/pinImage';
import { radius, spacing } from '@/constants/theme';
import {
  MAX_PIN_SUGGESTIONS,
  haveBySetName,
  setSuggestionDetail,
  suggestCharacters,
  suggestSets,
} from '@/utils/catalogueSearchSuggestions';
import { catalogueRecentsKey, loadRecentSearches, saveRecentSearches, withRecent } from '@/utils/recentSearches';
import { useSignedInUserId } from '@/context/AuthContext';

// The wording of #1002: Pin & Pop IDs are searchable too.
export const CATALOGUE_SEARCH_PLACEHOLDER = 'Search pins, sets or Pin & Pop ID';

export interface CatalogueSearchScreenProps {
  visible: boolean;
  /** The search on the Browse screen when this opened. */
  initialQuery: string;
  /** The typed words, as they change: the Browse screen searches with them. */
  onQueryChange: (query: string) => void;
  /** The search the pins below are for (the Browse screen's debounced search). */
  resultsQuery: string;
  rows: ReadonlyArray<CatalogueBrowsePin>;
  total: number | null;
  loading: boolean;
  /** Every set with its pin count (null: not known). Loaded once per opening. */
  loadSets: () => Promise<ReadonlyArray<readonly [string, number | null]>>;
  /** Cancel: back to the Browse screen with the search it had before. */
  onCancel: (previousQuery: string) => void;
  /** "See all" or the Search key: back to the list with this search. */
  onSeeAll: (query: string) => void;
  onPickSet: (setName: string) => void;
  onPickCharacter: (name: string) => void;
  onOpenPin: (id: string) => void;
}

export function CatalogueSearchScreen(props: CatalogueSearchScreenProps) {
  // Each opening starts fresh (typed words, sets list), so mount only while open.
  if (!props.visible) return null;
  return <SearchModal {...props} />;
}

function SearchModal({
  initialQuery, onQueryChange, resultsQuery, rows, total, loading, loadSets,
  onCancel, onSeeAll, onPickSet, onPickCharacter, onOpenPin,
}: CatalogueSearchScreenProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState(initialQuery);
  const opening = useRef(initialQuery);
  const [recents, setRecents] = useState<string[]>([]);
  // Recents belong to the signed-in account, not the device.
  const recentsKey = catalogueRecentsKey(useSignedInUserId());
  const [sets, setSets] = useState<ReadonlyArray<readonly [string, number | null]>>([]);
  // "You have X of Y": the collector's pins, by set (only while this is open).
  const { pins: ownedPins } = useOwnedPins();
  const haveBySet = useMemo(() => haveBySetName(ownedPins.map(o => o.pin)), [ownedPins]);

  useEffect(() => {
    let live = true;
    void loadRecentSearches(recentsKey).then(r => { if (live) setRecents(r); });
    void loadSets().then(s => { if (live) setSets(s); }).catch(() => { /* sets are a bonus: pins still show */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const typed = text.trim();
  // The pins below belong to the search the list last ran; until it catches
  // up with what's typed, show them as loading.
  const settled = !loading && resultsQuery.trim() === typed;

  const setSuggestions = useMemo(() => suggestSets(sets, typed, haveBySet), [sets, typed, haveBySet]);
  const characterSuggestions = useMemo(
    () => (settled ? suggestCharacters(rows, typed) : []),
    [settled, rows, typed],
  );
  const pinSuggestions = settled ? rows.slice(0, MAX_PIN_SUGGESTIONS) : [];
  const nothing = !!typed && settled && rows.length === 0 && setSuggestions.length === 0;

  const change = (q: string) => {
    setText(q);
    onQueryChange(q);
  };
  const remember = (term: string) => {
    const next = withRecent(recents, term);
    setRecents(next);
    void saveRecentSearches(next, recentsKey);
  };
  const seeAll = () => {
    if (typed) remember(typed);
    onSeeAll(typed);
  };
  const clearRecents = () => {
    setRecents([]);
    void saveRecentSearches([], recentsKey);
  };

  const heading = (label: string) => (
    <Text style={[styles.heading, { color: colors.homeMuted }]} accessibilityRole="header">{label}</Text>
  );

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={() => onCancel(opening.current)}>
      <View style={[styles.root, { backgroundColor: colors.homeBackground, paddingTop: insets.top + spacing.sm }]}>
        <View style={styles.bar}>
          <View style={[styles.field, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
            <Feather name="search" size={16} color={colors.homeMuted} style={styles.icon} />
            <TextInput
              value={text}
              onChangeText={change}
              // Shorter than the list's CATALOGUE_SEARCH_PLACEHOLDER so it fits beside Cancel at 320 pt.
              placeholder="Pins, sets or Pin & Pop ID"
              placeholderTextColor={colors.homeMuted}
              style={[styles.input, { color: colors.homeInk }]}
              autoFocus
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
              onSubmitEditing={seeAll}
              accessibilityLabel="Search the catalogue"
              testID="catalogue-search-input"
            />
            {text.length > 0 && (
              <TouchableOpacity
                onPress={() => change('')}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button"
                accessibilityLabel="Clear search"
              >
                <Feather name="x-circle" size={16} color={colors.homeMuted} />
              </TouchableOpacity>
            )}
          </View>
          <TouchableOpacity
            onPress={() => onCancel(opening.current)}
            hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            style={styles.cancel}
          >
            <Text style={[styles.cancelText, { color: colors.homeCoral }]}>Cancel</Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}
        >
          {!typed ? (
            recents.length > 0 ? (
              <View>
                <View style={styles.headingRow}>
                  {heading('Recent searches')}
                  <TouchableOpacity
                    onPress={clearRecents}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    accessibilityRole="button"
                    accessibilityLabel="Clear recent searches"
                  >
                    <Text style={[styles.link, { color: colors.homeCoral }]}>Clear</Text>
                  </TouchableOpacity>
                </View>
                {recents.map(r => (
                  <Row key={r} icon="clock" label={r} onPress={() => change(r)} accessibilityLabel={`Search ${r}`} />
                ))}
              </View>
            ) : (
              <Text style={[styles.hint, { color: colors.homeMuted }]}>
                Search by pin name, character, set, park, year or Pin & Pop ID. Your recent searches will show here.
              </Text>
            )
          ) : nothing ? (
            <View style={styles.empty}>
              <Feather name="search" size={28} color={colors.homeMuted} />
              <Text style={[styles.emptyTitle, { color: colors.homeInk }]}>No pins match “{typed}”</Text>
              <Text style={[styles.hint, { color: colors.homeMuted, textAlign: 'center' }]}>
                Try fewer words, or check the spelling. A character, set or year works too.
              </Text>
            </View>
          ) : (
            <View>
              {setSuggestions.length > 0 && (
                <View>
                  {heading('Sets')}
                  {setSuggestions.map(s => (
                    <Row
                      key={s.name}
                      icon="layers"
                      label={s.name}
                      detail={setSuggestionDetail(s)}
                      onPress={() => { remember(s.name); onPickSet(s.name); }}
                      accessibilityLabel={`Set ${s.name}, ${setSuggestionDetail(s)}`}
                    />
                  ))}
                </View>
              )}
              {characterSuggestions.length > 0 && (
                <View>
                  {heading('Characters')}
                  {characterSuggestions.map(c => (
                    <Row
                      key={c}
                      icon="user"
                      label={c}
                      onPress={() => { remember(c); onPickCharacter(c); }}
                      accessibilityLabel={`Character ${c}`}
                    />
                  ))}
                </View>
              )}
              {settled ? (
                pinSuggestions.length > 0 && (
                  <View>
                    {heading('Pins')}
                    {pinSuggestions.map(p => (
                      <TouchableOpacity
                        key={p.id}
                        onPress={() => { remember(typed); onOpenPin(p.id); }}
                        style={styles.row}
                        accessibilityRole="button"
                        accessibilityLabel={`Pin ${p.title}`}
                      >
                        <PinImage
                          source={getPinImageSource({ imageUrl: p.imageUrl } as CataloguePin)}
                          accessible={false}
                          style={[styles.thumb, { backgroundColor: colors.homeSurface }]}
                          contentFit="contain"
                        />
                        <View style={styles.rowText}>
                          <Text style={[styles.rowLabel, { color: colors.homeInk }]} numberOfLines={1}>{p.title}</Text>
                          <Text style={[styles.rowDetail, { color: colors.homeMuted }]} numberOfLines={1}>
                            {[p.setName, p.releaseYear].filter(Boolean).join(' · ')}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    ))}
                  </View>
                )
              ) : (
                <View style={styles.loading}>
                  <ActivityIndicator color={colors.homeCoral} />
                </View>
              )}
              {settled && rows.length > 0 && (
                <TouchableOpacity
                  onPress={seeAll}
                  style={[styles.seeAll, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                  accessibilityRole="button"
                  testID="catalogue-search-see-all"
                >
                  <Text style={[styles.seeAllText, { color: colors.homeInk }]}>
                    {total != null ? `See all ${total.toLocaleString()} ${total === 1 ? 'pin' : 'pins'}` : 'See all pins'}
                  </Text>
                  <Feather name="chevron-right" size={18} color={colors.homeMuted} />
                </TouchableOpacity>
              )}
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function Row({ icon, label, detail, onPress, accessibilityLabel }: {
  icon: React.ComponentProps<typeof Feather>['name'];
  label: string;
  detail?: string;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const colors = useColors();
  return (
    <TouchableOpacity onPress={onPress} style={styles.row} accessibilityRole="button" accessibilityLabel={accessibilityLabel}>
      <View style={[styles.rowIcon, { backgroundColor: colors.homeAqua }]}>
        <Feather name={icon} size={16} color={colors.homeInk} />
      </View>
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, { color: colors.homeInk }]} numberOfLines={2}>{label}</Text>
        {detail ? <Text style={[styles.rowDetail, { color: colors.homeMuted }]} numberOfLines={1}>{detail}</Text> : null}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, gap: spacing.sm, paddingBottom: spacing.sm },
  // minWidth 0: on narrow phones the field shrinks, so Cancel always fits.
  field: {
    flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', height: 44,
    borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: spacing.md,
  },
  icon: { marginRight: spacing.sm },
  input: { flex: 1, minWidth: 0, width: '100%', fontSize: 15, fontFamily: 'Inter_400Regular', padding: 0 },
  cancel: { minHeight: 44, justifyContent: 'center', flexShrink: 0 },
  cancelText: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: spacing.lg },
  heading: {
    fontSize: 12, fontFamily: 'Inter_600SemiBold', textTransform: 'uppercase', letterSpacing: 0.6,
    paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.xs,
  },
  link: { fontSize: 14, fontFamily: 'Inter_600SemiBold', paddingTop: spacing.lg, paddingBottom: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: spacing.lg, paddingVertical: spacing.xs, gap: spacing.md },
  rowIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  thumb: { width: 36, height: 36, borderRadius: radius.sm },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { fontSize: 15, fontFamily: 'Inter_500Medium' },
  rowDetail: { fontSize: 13, fontFamily: 'Inter_400Regular', marginTop: 1 },
  hint: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20, paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  empty: { alignItems: 'center', paddingTop: spacing.xl * 2, paddingHorizontal: spacing.lg, gap: spacing.sm },
  emptyTitle: { fontSize: 17, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
  loading: { paddingVertical: spacing.xl, alignItems: 'center' },
  seeAll: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginHorizontal: spacing.lg, marginTop: spacing.lg, minHeight: 48,
    paddingHorizontal: spacing.lg, borderWidth: 1, borderRadius: radius.lg,
  },
  seeAllText: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
});
