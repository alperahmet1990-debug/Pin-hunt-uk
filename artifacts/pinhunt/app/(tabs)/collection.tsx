import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCommunityPricesAvailable } from '@/hooks/useCommunityPricesAvailable';
import { Feather } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useColors } from '@/hooks/useColors';
import { useCollection } from '@/context/CollectionContext';
import { useProfile } from '@/context/ProfileContext';
import { useBoards } from '@/context/BoardsContext';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { setSummariesFromPins } from '@/utils/setSummariesFromPins';
import { ADD_PINS_LABEL, ADD_PINS_ROUTE } from '@/utils/addPinsOnboarding';
import { StartCollection } from '@/components/StartCollection';
import { PhotoGapsCard } from '@/components/PhotoGapsCard';
import { getPinImageSource } from '@/utils/pinImage';
import { EmptyState } from '@/components/EmptyState';
import { buildSetGroups, compareIsoDesc, compareText, indexBySet, partitionByStatus } from '@/utils/collectionDerive';
import { usePinActions } from '@/components/PinActionsSheet';
import { Button, IconButton } from '@/components/ui/Button';
import { BulkSelectBar, BULK_BAR_HEIGHT, tabBarOffset } from '@/components/BulkSelectBar';
import { usePinSelection } from '@/hooks/usePinSelection';
import { useTileSoldValues } from '@/hooks/useTileSoldValues';
import { SegmentedControl, Sheet, PopoverMenu, measureAnchor, PinTile, pinGridColumns, pinTileSize, PIN_GRID_GUTTER, SkeletonGrid } from '@/components/ui';
import { spacing } from '@/constants/theme';
import type { PopoverAnchor, SegmentedControlOption } from '@/components/ui';
import {
  type CataloguePin,
  type PinSetSummary,
} from '@workspace/pin-repository';
import { PinImage } from '@/components/ui/PinImage';
import { WhatsIsoSheet } from '@/components/WhatsIsoSheet';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { buildShareListText, shareListTitle, shareOrCopy, type ShareListKind } from '@/utils/shareList';
import { useToast } from '@/components/ui/Toast';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CollectionSummary } from '@/components/CollectionSummary';
import { CollectionValueCard } from '@/components/CollectionValueCard';
import { collectionValuePins } from '@/hooks/useCollectionValues';
import { BoardListRow, BoardMosaicCard, NewBoardCard, type BoardMosaicItem } from '@/components/BoardMosaicCard';
import { CollectionDeskPanel } from '@/components/CollectionDeskPanel';
import { DeskPlacesSection } from '@/components/locations/DeskPlacesSection';
import { PlacesLinkRow } from '@/components/locations/PlacesLinkRow';
import { getPinLocationService } from '@/lib/pinLocationService';
import { DraggablePin, PinDragProvider } from '@/components/PinDrag';
import { hasSidePanel, SIDE_PANEL_WIDTH } from '@/utils/deviceLayout';
import { BOARD_NAME_MAX, BOARD_SORT_LABELS, COLLECTION_VIEW_KEY, boardNameProblem, buildBoardItems, type BoardSort, type CollectionView } from '@/utils/collectionBoards';
import { copiesOf, isOnIso, splitForTrade } from '@/utils/holding';

// Boards is the default (UX-067, #340): boards first, with "All pins" as its
// first card. 'all' is the All pins view opened from that card, not a tab.
type Tab = 'boards' | 'all' | 'sets' | 'traders' | 'iso';
type SegmentTab = Exclude<Tab, 'all'>;
// No icons here — at 4-up and ~375px, the icon + gap is exactly the width
// "For Trade" needs to render without shrinking type or squeezing the pill.
const TAB_OPTIONS: SegmentedControlOption<SegmentTab>[] = [
  { value: 'boards', label: 'Boards', tone: 'coral' },
  { value: 'sets', label: 'Sets', tone: 'coral' },
  { value: 'traders', label: 'For Trade', tone: 'coral' },
  { value: 'iso', label: 'ISO', tone: 'coral' },
];
type SetProgressFilter = 'all' | 'progress' | 'complete';
type MetadataFilterKey = 'character' | 'series' | 'location' | 'year' | 'brand' | 'edition';
type MetadataFilters = Partial<Record<MetadataFilterKey, string>>;
interface GroupData {
  isGroup: true;
  id: string;
  title: string;
  subtitle: string;
  pins: CataloguePin[];
  isSet?: boolean;
  setId?: string;
  progress?: number;
  complete?: boolean;
}

type BoardGridItem = BoardMosaicItem & { isBoard: true };
interface NewBoardItem { id: '__new_board__'; isNewBoard: true }
const NEW_BOARD_ITEM: NewBoardItem = { id: '__new_board__', isNewBoard: true };
type GridItem = CataloguePin | GroupData | BoardGridItem | NewBoardItem;

type PinFilterType = 'all' | 'le' | 'open';
// No value sort: estimates aren't reliable enough to order by (B-P1-19).
type PinSortType = 'recent' | 'name' | 'year';

function pinMatchesSearch(pin: CataloguePin, query: string) {
  if (!query) return true;
  const q = query.toLowerCase();
  const metadata = [
    pin.title,
    pin.collection,
    pin.brand,
    pin.normalisedSeries,
    pin.origin,
    pin.releaseYear?.toString(),
    pin.releaseDate,
    pin.edition,
    pin.retailer,
    pin.manufacturer,
    ...(pin.characters || []),
    pin.allCharacters
  ].filter(Boolean).join(' ').toLowerCase();
  return metadata.includes(q);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function processPins(pins: CataloguePin[], filter: PinFilterType, sort: PinSortType, query: string, collectionMap: Record<string, any>) {
  let res = pins.filter(p => pinMatchesSearch(p, query));

  if (filter === 'le') {
    res = res.filter(p => (p.limitedEditionSize && p.limitedEditionSize > 0) || p.edition?.toLowerCase().includes('limited'));
  } else if (filter === 'open') {
    res = res.filter(p => !p.limitedEditionSize && (!p.edition || p.edition.toLowerCase().includes('open') || p.edition.toLowerCase().includes('core')));
  }

  // Plain string compares for ISO dates and a shared collator for names:
  // localeCompare per comparison is slow on thousands of pins (UX-051).
  res = res.sort((a, b) => {
    if (sort === 'name') return compareText(a.title || '', b.title || '');
    if (sort === 'year') {
      const releaseA = a.releaseDate || a.releaseYear?.toString() || '';
      const releaseB = b.releaseDate || b.releaseYear?.toString() || '';
      return compareIsoDesc(releaseA, releaseB);
    }
    return compareIsoDesc(collectionMap[a.id]?.dateAdded || '', collectionMap[b.id]?.dateAdded || '');
  });
  return res;
}

/** A full-width row that links out of the grid: icon, label, one-line detail, chevron. */
function LinkRow({ icon, label, detail, onPress, colors }: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  detail: string;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${detail}`}
      style={[s.linkRow, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
    >
      <View style={[s.linkRowIcon, { backgroundColor: colors.homeAqua }]}>
        <Feather name={icon} size={16} color={colors.homeCoralDeep} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[s.linkRowLabel, { color: colors.homeInk }]}>{label}</Text>
        <Text style={[s.linkRowDetail, { color: colors.homeMuted }]} numberOfLines={1}>{detail}</Text>
      </View>
      <Feather name="chevron-right" size={18} color={colors.homeMuted} />
    </TouchableOpacity>
  );
}

/** One-tap route from the For Trade and ISO tabs to Find Trades (UX-001). */
function FindTradesRow({ detail, onPress, colors }: {
  detail: string;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return <LinkRow icon="compass" label="Find trades for these" detail={detail} onPress={onPress} colors={colors} />;
}

/** Drag and drop between the grid and the Organise panel, on wide screens only. */
function DeskDrag({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return enabled ? <PinDragProvider>{children}</PinDragProvider> : <>{children}</>;
}

export default function CollectionScreen() {
  const colors = useColors();
  const { width: windowWidth } = useWindowDimensions();
  // iPad landscape and wide windows: the Organise panel sits beside the grid,
  // so the grid lays out in the width that's left (Collecting at home).
  const sidePanel = hasSidePanel(windowWidth);
  const screenWidth = sidePanel ? windowWidth - SIDE_PANEL_WIDTH : windowWidth;
  // Board and set cards: 2 across on phones, 3 on iPad widths.
  const cardColumns = screenWidth >= 800 ? 3 : 2;
  const gridCardWidth = (screenWidth - 16 * 2 - 12 * (cardColumns - 1)) / cardColumns;
  const pinColumns = pinGridColumns(screenWidth);
  const tileSize = pinTileSize(screenWidth, pinColumns, spacing.lg);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pinActions = usePinActions();
  // Bulk edits on All / For Trade / ISO (UX-017).
  const selection = usePinSelection();
  const communityPricesOn = useCommunityPricesAvailable();
  const params = useLocalSearchParams<{ tab?: string }>();
  const { collection } = useCollection();
  const { pins: catalogue, loading: catalogueLoading, ensurePins, ensureCollections, repository } = usePinCatalogue();
  const { customBoards, createBoard, getBoardPins } = useBoards();

  const [activeTab, setActiveTab] = useState<Tab>('boards');
  const [boardSort, setBoardSort] = useState<BoardSort>('recent');
  const [boardSortVisible, setBoardSortVisible] = useState(false);
  // Grid or list for Boards, remembered on this device (UX-067).
  const [boardView, setBoardView] = useState<CollectionView>('grid');
  useEffect(() => {
    AsyncStorage.getItem(COLLECTION_VIEW_KEY)
      .then(v => { if (v === 'grid' || v === 'list') setBoardView(v); })
      .catch(() => {});
  }, []);
  const changeBoardView = (view: CollectionView) => {
    setBoardView(view);
    AsyncStorage.setItem(COLLECTION_VIEW_KEY, view).catch(() => {});
  };
  const [searchActive, setSearchActive] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pinFilters, setPinFilters] = useState<MetadataFilters>({});
  const [allPinsSort, setAllPinsSort] = useState<PinSortType>('recent');
  const [allPinsFilterVisible, setAllPinsFilterVisible] = useState(false);
  const [setProgressFilter, setSetProgressFilter] = useState<SetProgressFilter>('all');

  const [traderFilter, setTraderFilter] = useState<PinFilterType>('all');
  const [traderSort, setTraderSort] = useState<PinSortType>('recent');
  const [isoFilter, setIsoFilter] = useState<PinFilterType>('all');
  const [isoSort, setIsoSort] = useState<PinSortType>('recent');
  const [setsSort, setSetsSort] = useState<'completion' | 'name' | 'year'>('completion');
  const [filterSheetTab, setFilterSheetTab] = useState<'traders' | 'iso' | 'sets' | null>(null);
  const [whatsIsoOpen, setWhatsIsoOpen] = useState(false);
  // Share my ISO / For Trade list (#146); a private profile explains first.
  const { profile } = useProfile();
  const [privateShare, setPrivateShare] = useState<ShareListKind | null>(null);
  const toast = useToast();

  const [addModalVisible, setAddModalVisible] = useState(false);
  const [addMenuAnchor, setAddMenuAnchor] = useState<PopoverAnchor | null>(null);
  const addButtonRef = useRef<View>(null);
  const openAddMenu = async () => {
    setAddMenuAnchor(await measureAnchor(addButtonRef));
    setAddModalVisible(true);
  };
  const [repoSetSummaries, setSetSummaries] = useState<PinSetSummary[]>([]);
  const [createBoardVisible, setCreateBoardVisible] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');

  useEffect(() => {
    const tab = params.tab;
    if (tab && ['boards', 'all', 'sets', 'traders', 'iso'].includes(tab)) {
      setActiveTab(tab as Tab);
      setSearchQuery('');
      setSearchActive(false);
      setPinFilters({});
      setAllPinsSort('recent');
      setSetProgressFilter('all');
      setSetsSort('completion');
      setTraderFilter('all');
      setTraderSort('recent');
      setIsoFilter('all');
      setIsoSort('recent');
      // Clear the param once applied, so tapping the same Home tile again
      // later is a fresh change and re-selects the tab (UXR-09).
      router.setParams({ tab: undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- router is stable; only react to the param
  }, [params.tab]);

  const topPad = Platform.OS === 'web' ? Math.max(insets.top, 40) : insets.top;
  const botPad = Platform.OS === 'web' ? 120 : insets.bottom + 120;

  const ownedIds = useMemo(() => new Set(Object.values(collection).filter(e => e.status === 'owned' || e.status === 'for_trade').map(e => e.pinId)), [collection]);
  // Value totals (valuation UI): held pins with their per-copy counts.
  const valuePins = useMemo(() => collectionValuePins(collection), [collection]);
  const copyCount = useMemo(() => Object.values(collection).reduce((sum, e) => sum + copiesOf(e), 0), [collection]);
  const forTradeIds = useMemo(() => new Set(Object.values(collection).filter(e => e.status === 'for_trade').map(e => e.pinId)), [collection]);
  const wantedIds = useMemo(() => new Set(Object.values(collection).filter(isOnIso).map(e => e.pinId)), [collection]);
  // Where pins live (#547): shown only when there's a place to read them from.
  const placesOn = getPinLocationService() !== null;
  const ownedIdList = useMemo(() => [...ownedIds], [ownedIds]);
  // No pins and no boards yet (TestFlight feedback, 11 Nov 2026).
  const collectionEmpty = ownedIds.size === 0 && customBoards.length === 0;

  // True while the catalogue rows for collection entries are being fetched,
  // so the grid shows placeholders rather than "No pins yet" (UX-045).
  const [resolvingPins, setResolvingPins] = useState(false);
  useEffect(() => {
    const pinIds = Object.values(collection).map(entry => entry.pinId);
    if (pinIds.length === 0) return;
    let cancelled = false;
    setResolvingPins(true);
    Promise.resolve(ensurePins(pinIds)).finally(() => { if (!cancelled) setResolvingPins(false); });
    return () => { cancelled = true; };
  }, [collection, ensurePins]);

  // Sets the collector has started, as a stable key so effects don't re-run on every catalogue change.
  const startedSetsKey = useMemo(() => {
    const names = new Set<string>();
    for (const pin of catalogue) {
      if (ownedIds.has(pin.id) && pin.collection) names.add(pin.collection);
    }
    return JSON.stringify([...names].sort());
  }, [catalogue, ownedIds]);

  useEffect(() => {
    const names: string[] = JSON.parse(startedSetsKey);
    if (names.length > 0) void ensureCollections(names);
  }, [startedSetsKey, ensureCollections]);

  const [summariesLoading, setSummariesLoading] = useState(!!repository);
  useEffect(() => {
    if (!repository) return;
    let cancelled = false;
    setSummariesLoading(true);
    // Only the started sets: the full list is ~13k sets (Pin & Pop).
    repository.getSetSummaries(JSON.parse(startedSetsKey) as string[])
      .then(summaries => {
        if (!cancelled) setSetSummaries(summaries);
      })
      .catch(() => {
        if (!cancelled) setSetSummaries([]);
      })
      .finally(() => {
        if (!cancelled) setSummariesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repository, startedSetsKey]);
  // Mock mode has no set summaries endpoint, so derive them from the catalogue.
  const setSummaries = useMemo(
    () => (repository ? repoSetSummaries : setSummariesFromPins(catalogue)),
    [repository, repoSetSummaries, catalogue],
  );

  // One pass for all three lists, and pins indexed by set once (UX-051).
  const { owned: ownedPins, forTrade: forTradePins, wanted: wantedPins } = useMemo(
    () => partitionByStatus(catalogue, collection),
    [catalogue, collection],
  );
  const pinsBySet = useMemo(() => indexBySet(catalogue), [catalogue]);

  const automaticSetGroups = useMemo<GroupData[]>(
    () => buildSetGroups(setSummaries, pinsBySet, ownedPins, collection),
    [setSummaries, pinsBySet, ownedPins, collection],
  );

  const setGroups = useMemo<GroupData[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    return automaticSetGroups
      .filter(group =>
        (!query || group.title.toLowerCase().includes(query)) &&
        (setProgressFilter === 'all' || (setProgressFilter === 'complete' ? group.complete : !group.complete)),
      )
      .sort((a, b) => {
        if (setsSort === 'completion') {
          return (b.progress || 0) - (a.progress || 0);
        }
        if (setsSort === 'name') {
          return compareText(a.title, b.title);
        }
        if (setsSort === 'year') {
          const aYear = a.pins[0]?.releaseYear || 0;
          const bYear = b.pins[0]?.releaseYear || 0;
          return bYear - aYear;
        }
        return 0;
      });
  }, [automaticSetGroups, searchQuery, setProgressFilter, setsSort]);

  const metadataOptions = useMemo<Record<MetadataFilterKey, string[]>>(() => {
    const values: Record<MetadataFilterKey, Set<string>> = {
      character: new Set(), series: new Set(), location: new Set(),
      year: new Set(), brand: new Set(), edition: new Set(),
    };
    ownedPins.forEach(pin => {
      // all_characters is "A, B" (Pin & Pop, CTP) or "A; B" (older imports).
      (pin.characters.length ? pin.characters : (pin.allCharacters?.split(/[;,]/) ?? [])).map(v => v.trim()).filter(Boolean).forEach(v => values.character.add(v));
      // The set name collectors see; normalised_series is an internal key ("pin_and_pop | <slug>").
      if (pin.collection || pin.normalisedSeries) values.series.add(pin.collection || pin.normalisedSeries!);
      if (pin.origin) values.location.add(pin.origin);
      const year = pin.releaseYear?.toString() || pin.releaseDate?.slice(0, 4);
      if (year) values.year.add(year);
      if (pin.brand) values.brand.add(pin.brand);
      if (pin.edition) values.edition.add(pin.edition);
    });
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, [...value].sort()])) as Record<MetadataFilterKey, string[]>;
  }, [ownedPins]);

  const filteredOwnedPins = useMemo(() => {
    const matchesFilter = (pin: CataloguePin, key: MetadataFilterKey, value: string) => {
      if (key === 'character') return [...pin.characters, ...(pin.allCharacters?.split(/[;,]/).map(v => v.trim()) ?? [])].includes(value);
      if (key === 'series') return (pin.collection || pin.normalisedSeries) === value;
      if (key === 'location') return pin.origin === value;
      if (key === 'year') return (pin.releaseYear?.toString() || pin.releaseDate?.slice(0, 4)) === value;
      if (key === 'brand') return pin.brand === value;
      return pin.edition === value;
    };
    const filtered = ownedPins.filter(pin =>
      pinMatchesSearch(pin, searchQuery) &&
      Object.entries(pinFilters).every(([key, value]) => !value || matchesFilter(pin, key as MetadataFilterKey, value)),
    );
    return processPins(filtered, 'all', allPinsSort, '', collection);
  }, [ownedPins, searchQuery, pinFilters, allPinsSort, collection]);

  const boardItems = useMemo(
    () => buildBoardItems(customBoards, getBoardPins, ownedPins, collection, boardSort, searchQuery,
      { count: ownedIds.size, tradeCount: forTradeIds.size }, pinMatchesSearch),
    [customBoards, getBoardPins, ownedPins, collection, boardSort, searchQuery, ownedIds, forTradeIds],
  );

  const filteredTraderPins = useMemo(() => {
    return processPins(forTradePins, traderFilter, traderSort, searchQuery, collection);
  }, [forTradePins, traderFilter, traderSort, searchQuery, collection]);

  const filteredIsoPins = useMemo(() => {
    return processPins(wantedPins, isoFilter, isoSort, searchQuery, collection);
  }, [wantedPins, isoFilter, isoSort, searchQuery, collection]);

  const shareList = async (kind: ShareListKind) => {
    if (profile?.profileVisibility === 'private') {
      setPrivateShare(kind);
      return;
    }
    const list = kind === 'iso' ? wantedPins : forTradePins;
    const message = buildShareListText(kind, list.map(p => p.title), profile?.username);
    if (!message) return;
    const result = await shareOrCopy(message, shareListTitle(kind));
    if (result === 'copied') toast.show({ message: 'List copied. Paste it into WhatsApp or a group chat.' });
  };

  // For Trade tiles show a home-market sold value where one is published (#915): one request for the list.
  const traderPinIds = useMemo(() => (activeTab === 'traders' ? filteredTraderPins.map(p => p.id) : []), [activeTab, filteredTraderPins]);
  const soldLabelFor = useTileSoldValues(traderPinIds);
  // The list re-renders when the selection or the sold labels change, not on every render.
  const listExtraData = useMemo(() => [selection.selected, soldLabelFor], [selection.selected, soldLabelFor]);
  const gridData = useMemo<GridItem[]>(() => {
    if (activeTab === 'boards') {
      // Nothing collected and no boards yet: the "start collecting" empty state.
      if (ownedIds.size === 0 && customBoards.length === 0 && !searchQuery) return [];
      const cards: GridItem[] = boardItems.map(item => ({ ...item, isBoard: true as const }));
      return searchQuery ? cards : [...cards, NEW_BOARD_ITEM];
    }
    if (activeTab === 'all') return filteredOwnedPins;
    if (activeTab === 'sets') return setGroups;
    if (activeTab === 'traders') return filteredTraderPins;
    if (activeTab === 'iso') return filteredIsoPins;
    return [];
  }, [activeTab, boardItems, searchQuery, ownedIds, customBoards, filteredOwnedPins, setGroups, filteredTraderPins, filteredIsoPins]);
  // Pin tabs use the shared 3-column PinTile grid (B-P1-04); Sets and Boards use 2-up cards.
  const pinGrid = activeTab !== 'sets' && activeTab !== 'boards';
  const boardList = activeTab === 'boards' && boardView === 'list';
  const numColumns = pinGrid ? pinColumns : boardList ? 1 : cardColumns;
  // Nothing to show yet but this tab has entries whose pins are still on
  // their way: placeholders instead of the empty state (UX-045).
  const tabEntryCount = activeTab === 'traders' ? forTradeIds.size : activeTab === 'iso' ? wantedIds.size : ownedIds.size;
  const showSkeleton = activeTab !== 'boards' && gridData.length === 0 && tabEntryCount > 0 && !searchQuery &&
    (catalogueLoading || resolvingPins || (activeTab === 'sets' && summariesLoading));
  const visiblePinIds = useMemo(
    () => (pinGrid ? (gridData as CataloguePin[]).map(p => p.id) : []),
    [pinGrid, gridData],
  );
  // Selected ids in the order they appear, for the bulk bar.
  const selectedIds = useMemo(() => [...selection.selected], [selection.selected]);
  const allPinsFiltered = Object.keys(pinFilters).length > 0 || allPinsSort !== 'recent';

  const handleGroupPress = (item: GroupData) => {
    if (item.isSet) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      router.push({ pathname: '/set/[collection]' as any, params: { collection: item.title } });
    }
  };

  const newBoardProblem = boardNameProblem(newBoardName, customBoards);
  const handleCreateBoard = () => {
    const name = newBoardName.trim();
    if (!name || newBoardProblem) return;
    if (Platform.OS !== 'web') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const board = createBoard(name);
    setNewBoardName('');
    setCreateBoardVisible(false);
    router.push({ pathname: '/board/[id]', params: { id: board.id } });
  };

  const renderHeader = () => (
    <View style={s.headerContent}>
      {/* Page Header */}
      <View style={s.pageHeader}>
        <Text style={[s.pageTitle, { color: colors.homeInk }]}>My Collection</Text>
        <View style={s.headerActions}>
          <IconButton
            icon="search"
            iconSize={24}
            accessibilityLabel={searchActive ? 'Close search' : 'Search my collection'}
            active={searchActive}
            onPress={() => {
              setSearchActive(!searchActive);
              if (searchActive) setSearchQuery('');
            }}
          />
          <View ref={addButtonRef} collapsable={false}>
            <IconButton icon="plus" iconSize={24} accessibilityLabel="Add pins" testID="collection-add" onPress={openAddMenu} />
          </View>
        </View>
      </View>

      <View style={s.tabsRow}>
        <SegmentedControl
          options={TAB_OPTIONS}
          value={activeTab === 'all' ? 'boards' : activeTab}
          onChange={tab => {
            if (Platform.OS !== 'web') Haptics.selectionAsync();
            setActiveTab(tab);
            setSearchQuery('');
            setSearchActive(false);
            selection.stop();
          }}
        />
      </View>

      {/* Contributors: owned pins with no catalogue photo yet (UX-056). */}
      <PhotoGapsCard style={s.photoGapsCard} />

      {/* Contextual Stats & Search */}
      <View style={s.contextualArea}>
        {/* Nothing to count, arrange or sort yet: StartCollection says how to begin. */}
        {activeTab === 'boards' && !collectionEmpty && (
          <>
          <CollectionSummary
            style={s.summary}
            stats={[
              { value: ownedIds.size, label: 'Total pins', icon: 'map-pin', detail: copyCount > ownedIds.size ? `${copyCount.toLocaleString()} copies` : undefined },
              { value: customBoards.length, label: 'Boards', icon: 'grid' },
              { value: forTradeIds.size, label: 'For Trade', icon: 'repeat', tone: 'trade' },
            ]}
          />
          <CollectionValueCard pins={valuePins} style={[s.summary, { marginTop: spacing.md }]} />
          {placesOn && !sidePanel && (
            <View style={s.placesRow}>
              <PlacesLinkRow ownedIds={ownedIdList} onPress={() => router.push('/places')} />
            </View>
          )}
          <View style={s.toolbar}>
            <View style={[s.viewToggle, { backgroundColor: colors.homeAqua }]} accessibilityRole="radiogroup">
              {(['grid', 'list'] as const).map(view => (
                <TouchableOpacity
                  key={view}
                  onPress={() => changeBoardView(view)}
                  accessibilityRole="radio"
                  accessibilityLabel={view === 'grid' ? 'Grid view' : 'List view'}
                  accessibilityState={{ selected: boardView === view }}
                  style={[s.viewToggleBtn, boardView === view && { backgroundColor: colors.homeSurface }]}
                >
                  <Feather name={view === 'grid' ? 'grid' : 'list'} size={17} color={boardView === view ? colors.homeCoral : colors.homeMuted} />
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity
              onPress={() => setBoardSortVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={`Sort boards: ${BOARD_SORT_LABELS[boardSort]}`}
              style={s.sortBtn}
            >
              <Text style={[s.sortBtnText, { color: colors.homeCoral }]}>{BOARD_SORT_LABELS[boardSort]}</Text>
              <Feather name="chevron-down" size={16} color={colors.homeCoral} />
            </TouchableOpacity>
          </View>
          </>
        )}
        {activeTab === 'all' && (
          <>
          <TouchableOpacity
            onPress={() => { setActiveTab('boards'); selection.stop(); }}
            accessibilityRole="button"
            accessibilityLabel="Back to boards"
            style={s.backToBoards}
          >
            <Feather name="chevron-left" size={18} color={colors.homeCoral} />
            <Text style={[s.sortBtnText, { color: colors.homeCoral }]}>Boards</Text>
          </TouchableOpacity>
          <View style={[s.statsRow, { justifyContent: 'space-between' }]}>
            <Text style={[s.statText, { color: colors.homeInk }]}>
              {ownedIds.size} <Text style={{ color: colors.homeMuted }}>{ownedIds.size === 1 ? 'pin' : 'pins'}</Text>
            </Text>
            <View style={{ flexDirection: 'row', gap: 4 }}>
              {!selection.active && filteredOwnedPins.length > 0 && (
                <TouchableOpacity onPress={selection.start} style={s.iconStatBtn} accessibilityRole="button" accessibilityLabel="Select pins">
                  <Feather name="check-square" size={16} color={colors.homeInk} />
                  <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Select</Text>
                </TouchableOpacity>
              )}
              {!searchActive && ownedIds.size > 0 && (
              <TouchableOpacity onPress={() => setAllPinsFilterVisible(true)} style={s.iconStatBtn} accessibilityRole="button" accessibilityLabel="Filter and sort pins">
                <Feather name="sliders" size={16} color={allPinsFiltered ? colors.homeCoral : colors.homeInk} />
                <Text style={[s.iconStatBtnText, { color: allPinsFiltered ? colors.homeCoral : colors.homeInk }]}>Filter</Text>
              </TouchableOpacity>
            )}
            </View>
          </View>
          </>
        )}
        {activeTab === 'sets' && (
          <View style={[s.statsRow, { justifyContent: 'space-between' }]}>
            <View style={{ flexDirection: 'row', gap: 16 }}>
              <Text style={[s.statText, { color: colors.homeInk }]}>
                {ownedIds.size} <Text style={{ color: colors.homeMuted }}>Pins</Text>
              </Text>
              <Text style={[s.statText, { color: colors.homeInk }]}>
                {automaticSetGroups.length} <Text style={{ color: colors.homeMuted }}>Sets</Text>
              </Text>
              <Text style={[s.statText, { color: colors.homeInk }]}>
                {automaticSetGroups.filter(g => g.complete).length} <Text style={{ color: colors.homeMuted }}>Complete</Text>
              </Text>
            </View>
            {!searchActive && (
              <TouchableOpacity onPress={() => setFilterSheetTab('sets')} accessibilityRole="button" accessibilityLabel="Sort and filter sets" style={s.iconStatBtn}>
                <Feather name="sliders" size={16} color={colors.homeInk} />
                <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Sort</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        {activeTab === 'traders' && (
          <>
          {/* Wraps the actions onto their own line when they don't fit (#146). */}
          <View style={[s.statsRow, s.statsRowWrap]}>
            <Text style={[s.statText, s.statCount, { color: colors.homeInk }]}>
              {forTradePins.length} <Text style={{ color: colors.homeMuted }}>For Trade</Text>
            </Text>
            <View style={s.statActions}>
              {!selection.active && forTradePins.length > 0 && (
                <IconButton icon="share" iconSize={17} color={colors.homeInk} accessibilityLabel="Share your For Trade list" onPress={() => shareList('for_trade')} />
              )}
              {!selection.active && filteredTraderPins.length > 0 && (
                <TouchableOpacity onPress={selection.start} style={s.iconStatBtn} accessibilityRole="button" accessibilityLabel="Select pins">
                  <Feather name="check-square" size={16} color={colors.homeInk} />
                  <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Select</Text>
                </TouchableOpacity>
              )}
              {!searchActive && (
                <TouchableOpacity onPress={() => setFilterSheetTab('traders')} accessibilityRole="button" accessibilityLabel="Sort and filter For Trade" style={s.iconStatBtn}>
                  <Feather name="sliders" size={16} color={colors.homeInk} />
                  <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Sort</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
          {forTradePins.length > 0 && !searchActive && (
            <FindTradesRow
              detail="See who wants your For Trade pins"
              onPress={() => router.push('/find-trades')}
              colors={colors}
            />
          )}
          {/* Price my trade pins (CV-05, #516), once community prices are live. */}
          {forTradePins.length > 0 && !searchActive && communityPricesOn && (
            <LinkRow
              icon="tag"
              label="Price my trade pins"
              detail="Get ready for a trading day or pin event"
              onPress={() => router.push('/price-trade-pins' as never)}
              colors={colors}
            />
          )}
          </>
        )}
        {activeTab === 'iso' && (
          <>
          <View style={[s.statsRow, s.statsRowWrap]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Text style={[s.statText, s.statCount, { color: colors.homeInk }]}>
                {wantedPins.length} <Text style={{ color: colors.homeMuted }}>ISO</Text>
              </Text>
              {/* The one place ISO is explained (#65, docs/design/glossary.md). */}
              <TouchableOpacity onPress={() => setWhatsIsoOpen(true)} style={s.iconStatBtn} accessibilityRole="button" accessibilityLabel="What's ISO?">
                <Feather name="help-circle" size={15} color={colors.homeCoralDeep} />
                <Text style={[s.iconStatBtnText, { color: colors.homeCoralDeep }]}>What's ISO?</Text>
              </TouchableOpacity>
            </View>
            <View style={s.statActions}>
              {!selection.active && wantedPins.length > 0 && (
                <IconButton icon="share" iconSize={17} color={colors.homeInk} accessibilityLabel="Share your ISO list" onPress={() => shareList('iso')} />
              )}
              {!selection.active && filteredIsoPins.length > 0 && (
                <TouchableOpacity onPress={selection.start} style={s.iconStatBtn} accessibilityRole="button" accessibilityLabel="Select pins">
                  <Feather name="check-square" size={16} color={colors.homeInk} />
                  <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Select</Text>
                </TouchableOpacity>
              )}
              {!searchActive && (
                <TouchableOpacity onPress={() => setFilterSheetTab('iso')} accessibilityRole="button" accessibilityLabel="Sort and filter ISO" style={s.iconStatBtn}>
                  <Feather name="sliders" size={16} color={colors.homeInk} />
                  <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Sort</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
          {wantedPins.length > 0 && !searchActive && (
            <FindTradesRow
              detail="See who has your ISO pins"
              onPress={() => router.push('/find-trades')}
              colors={colors}
            />
          )}
          </>
        )}

        {pinGrid && selection.active && (
          <View style={[s.selectionRow, { backgroundColor: colors.homeAqua }]}>
            <Text accessibilityLiveRegion="polite" style={[s.statText, { color: colors.homeInk, flex: 1 }]}>
              {selection.count} selected
            </Text>
            {/* Select all respects the current search and filters. */}
            <TouchableOpacity onPress={() => selection.toggleAll(visiblePinIds)} accessibilityRole="button" style={s.iconStatBtn}>
              <Text style={[s.iconStatBtnText, { color: colors.homeCoralDeep }]}>
                {selection.allSelected(visiblePinIds) ? 'Clear' : `Select all ${visiblePinIds.length}`}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={selection.stop} accessibilityRole="button" accessibilityLabel="Cancel selecting" style={s.iconStatBtn}>
              <Text style={[s.iconStatBtnText, { color: colors.homeInk }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        )}

        {searchActive && (
          <View style={s.controlsRow}>
            <View style={[s.searchBox, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
              <Feather name="search" size={16} color={colors.homeMuted} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder={activeTab === 'boards' ? 'Search boards' : activeTab === 'all' ? 'Search pins' : activeTab === 'traders' ? 'Search For Trade' : activeTab === 'iso' ? 'Search ISO' : 'Search sets'}
                placeholderTextColor={colors.homeMuted}
                style={[s.searchInput, { color: colors.homeInk }]}
                returnKeyType="search"
                autoFocus
              />
              {searchQuery ? (
                <IconButton icon="x-circle" iconSize={16} color={colors.homeMuted} accessibilityLabel="Clear search" onPress={() => setSearchQuery('')} style={s.inputClear} />
              ) : null}
            </View>
            <TouchableOpacity
              style={[s.utilBtn, {
                backgroundColor: colors.homeSurface,
                borderColor: activeTab === 'all' && allPinsFiltered ? colors.homeCoral : colors.homeLine,
              }]}
              accessibilityRole="button"
              accessibilityLabel="Filter and sort"
              onPress={() => {
                if (activeTab === 'all') setAllPinsFilterVisible(true);
                else if (activeTab === 'boards') setBoardSortVisible(true);
                else setFilterSheetTab(activeTab);
              }}
            >
              <Feather name="sliders" size={18} color={activeTab === 'all' && allPinsFiltered ? colors.homeCoral : colors.homeInk} />
            </TouchableOpacity>
          </View>
        )}
      </View>
    </View>
  );

  // The empty For Trade tab's action opens the user's own pins with Select on,
  // so they can pick pins and mark them For Trade from the bulk bar (#463).
  const chooseOwnedPinsToTrade = () => {
    setActiveTab('all');
    setSearchQuery('');
    setSearchActive(false);
    setPinFilters({});
    if (ownedIds.size > 0) selection.start();
  };

  const renderEmpty = () => {
    if (showSkeleton) {
      return pinGrid ? (
        <SkeletonGrid sidePadding={0} tileSize={tileSize} columns={pinColumns} label="Loading your pins" />
      ) : (
        <SkeletonGrid sidePadding={0} tileSize={gridCardWidth} columns={2} gap={12} rows={2} label="Loading your sets" />
      );
    }
    if (activeTab === 'boards' && searchQuery) {
      return <EmptyState icon="search" title="Nothing found" subtitle="No boards or pins match. Try a different search term." />;
    }
    if (activeTab === 'all' || activeTab === 'boards') {
      if (searchActive && searchQuery || Object.keys(pinFilters).length > 0) {
        return <EmptyState icon="search" title="No pins found" subtitle="Try changing your search or filters." />;
      }
      // The same two ways in as the + menu (#353), catalogue first.
      return (
        <StartCollection
          onAddFromCatalogue={() => router.push(ADD_PINS_ROUTE)}
          onScan={() => router.push('/(tabs)/scan')}
        />
      );
    }
    if (activeTab === 'sets') {
      if (searchActive && searchQuery) return <EmptyState icon="search" title="No results found" subtitle="Try a different search term." />;
      if (setProgressFilter !== 'all') {
        return <EmptyState icon="bookmark" title="No sets found" subtitle="No sets match this progress filter." actionLabel="Show all sets" onAction={() => setSetProgressFilter('all')} />;
      }
      return <EmptyState icon="bookmark" title="No sets started" subtitle="Sets appear here automatically once you own a pin from one." actionLabel={ADD_PINS_LABEL} onAction={() => router.push(ADD_PINS_ROUTE)} />;
    }
    if (activeTab === 'traders') {
      if (searchActive && searchQuery || traderFilter !== 'all') return <EmptyState icon="search" title="No pins found" subtitle="Try changing your search or filters." />;
      return <EmptyState icon="repeat" title="No pins for trade yet" subtitle="Mark pins you own as For Trade and they'll show up here." actionLabel="Choose pins to trade" onAction={chooseOwnedPinsToTrade} />;
    }
    if (activeTab === 'iso') {
      if (searchActive && searchQuery || isoFilter !== 'all') return <EmptyState icon="search" title="No pins found" subtitle="Try changing your search or filters." />;
      return <EmptyState icon="bookmark" title="No ISO pins yet" subtitle="Add the pins you're looking for to your ISO to keep track of them." actionLabel="Browse the catalogue" onAction={() => router.push('/browse-catalogue')} />;
    }
    return null;
  };

  return (
    <View style={[s.root, { backgroundColor: colors.homeBackground, paddingTop: topPad }]}>
      <DeskDrag enabled={sidePanel}>
      <View style={s.deskRow}>
      <FlatList<GridItem>
        style={s.deskMain}
        data={gridData}
        keyExtractor={item => item.id}
        numColumns={numColumns}
        key={pinGrid ? `pin-grid-${pinColumns}` : boardList ? 'list-1' : `grid-${cardColumns}`}
        // Later batches stay small for collections of thousands of pins (UX-051);
        // the first render keeps FlatList's default 10 rows.
        maxToRenderPerBatch={4}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={renderHeader}
        ListEmptyComponent={renderEmpty}
        ListFooterComponent={
          activeTab === 'sets' && gridData.length > 0 ? (
            // Sets only lists sets you've started; this reaches the rest (UX-025).
            <View style={s.listFooter}>
              <LinkRow
                icon="grid"
                label="Browse all sets"
                detail="Find new sets to start"
                onPress={() => router.push('/browse-catalogue')}
                colors={colors}
              />
            </View>
          ) : null
        }
        columnWrapperStyle={numColumns === 1 ? undefined : pinGrid ? s.pinGridRow : s.gridRow}
        ItemSeparatorComponent={boardList ? () => <View style={{ height: spacing.sm }} /> : undefined}
        contentContainerStyle={[s.flatListContent, { paddingBottom: botPad + (selection.active && !sidePanel ? BULK_BAR_HEIGHT : 0) }]}
        extraData={listExtraData}
        renderItem={({ item }) => {
          if ('isNewBoard' in item) {
            return boardList ? (
              <LinkRow icon="plus" label="New board" detail="Group pins however you like" onPress={() => setCreateBoardVisible(true)} colors={colors} />
            ) : (
              <NewBoardCard width={gridCardWidth} onPress={() => setCreateBoardVisible(true)} />
            );
          }
          if ('isBoard' in item) {
            const open = () => (item.isAll
              ? setActiveTab('all')
              : router.push({ pathname: '/board/[id]', params: { id: item.id } }));
            return boardList
              ? <BoardListRow item={item} onPress={open} />
              : <BoardMosaicCard item={item} width={gridCardWidth} onPress={open} />;
          }
          if ('isGroup' in item) {
            const group = item as GroupData;

            // Sets use the visual group card
            const preview = group.pins.slice(0, 4);
            return (
              <TouchableOpacity onPress={() => handleGroupPress(group)} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={`${group.title}, ${group.subtitle}`} style={[s.groupCard, { width: gridCardWidth, backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <View style={[s.groupPreviewArea, { height: gridCardWidth * 0.8, backgroundColor: colors.homeAqua }]}>
                  {preview.length === 0 ? (
                    <View style={s.groupEmpty}>
                      <Feather name="folder" size={24} color={colors.homeMuted} />
                    </View>
                  ) : preview.length === 1 ? (
                    <PinImage source={getPinImageSource(preview[0])} style={s.groupPreviewSingle} />
                  ) : (
                    <View style={s.groupPreviewGrid} testID="set-preview-grid">
                      {preview.map(p => (
                        // Two pins sit side by side at full height; three or four make a 2x2 mosaic.
                        <PinImage key={p.id} source={getPinImageSource(p)} style={[s.groupPreviewSmall, preview.length === 2 && s.groupPreviewHalf, { borderColor: colors.homeSurface }]} />
                      ))}
                    </View>
                  )}
                </View>
                <View style={s.groupCardBottom}>
                  <Text style={[s.groupCardTitle, { color: colors.homeInk }]} numberOfLines={1}>{group.title}</Text>
                  <Text style={[s.groupCardSub, { color: colors.homeMuted }]} numberOfLines={1}>{group.subtitle}</Text>
                  {group.progress !== undefined && (
                    <View style={[s.groupProgressTrack, { backgroundColor: colors.homeAqua }]}>
                      <View style={[s.groupProgressFill, { width: `${Math.max(group.progress * 100, 2)}%`, backgroundColor: group.complete ? colors.owned : colors.homeCoral }]} />
                    </View>
                  )}
                </View>
              </TouchableOpacity>
            );
          }
          const pin = item as CataloguePin;
          const entry = collection[pin.id];
          const tile = (
              <PinTile
                title={pin.title}
                imageUrl={pin.imageUrl}
                size={tileSize}
                // For Trade and ISO tabs already say the status; All marks only For Trade.
                // A split pin is marked on the For Trade tab too: ×3 alone would read as 3 to trade.
                status={entry?.status === 'for_trade' && (activeTab === 'all' || splitForTrade(entry)) ? 'for_trade' : undefined}
                copies={entry?.quantity}
                splitCopies={splitForTrade(entry)}
                soldLabel={activeTab === 'traders' ? soldLabelFor(pin.id) : undefined}
                selected={selection.active ? selection.has(pin.id) : undefined}
                onPress={() => (selection.active
                  ? selection.toggle(pin.id)
                  : router.push({ pathname: '/pin/[id]', params: { id: pin.id } }))}
                onLongPress={selection.active ? undefined : () => pinActions.open(pin)}
                {...(selection.active ? {} : pinActions.a11y(pin))}
              />
          );
          return (
            <View style={{ width: tileSize }}>
              {sidePanel && selection.active ? (
                // iPad: drag the selection (with this pin) onto the Organise panel.
                <DraggablePin
                  getIds={() => (selection.has(pin.id) ? selectedIds : [...selectedIds, pin.id])}
                  onDragStart={() => { if (!selection.has(pin.id)) selection.toggle(pin.id); }}
                >
                  {tile}
                </DraggablePin>
              ) : tile}
            </View>
          );
        }}
      />
      {sidePanel && (
        <CollectionDeskPanel
          selecting={pinGrid && selection.active}
          ids={selectedIds}
          onStartSelecting={() => {
            if (!pinGrid) { setActiveTab('all'); setSearchQuery(''); setSearchActive(false); }
            selection.start();
          }}
          onDone={selection.stop}
          onOpenBoard={id => router.push({ pathname: '/board/[id]', params: { id } })}
          onOpenStatus={status => {
            setActiveTab(status === 'for_trade' ? 'traders' : status === 'wanted' ? 'iso' : 'all');
            setSearchQuery('');
            setSearchActive(false);
          }}
          counts={{ owned: ownedIds.size, forTrade: forTradeIds.size, iso: wantedIds.size }}
          extraSection={placesOn ? (
            <DeskPlacesSection
              selecting={pinGrid && selection.active}
              ids={selectedIds}
              ownedIds={ownedIdList}
              onOpenPlaces={() => router.push('/places')}
              onDone={selection.stop}
            />
          ) : null}
        />
      )}
      </View>
      </DeskDrag>

      {/* Add menu: an iOS-style pull-down from the + button. Three ways in, one door to the catalogue (#353). */}
      <PopoverMenu
        visible={addModalVisible}
        anchor={addMenuAnchor}
        onClose={() => setAddModalVisible(false)}
        accessibilityLabel="Add to Collection"
        items={[
          { key: 'scan', icon: 'camera', label: 'Scan a pin', sub: 'Point your camera at a pin', onPress: () => router.push('/(tabs)/scan'), testID: 'add-menu-scan' },
          { key: 'catalogue', icon: 'grid', label: ADD_PINS_LABEL, sub: 'Search or browse sets', onPress: () => router.push(ADD_PINS_ROUTE), testID: 'add-menu-catalogue' },
          { key: 'board', icon: 'folder-plus', label: 'New board', sub: 'Group pins however you like', onPress: () => setCreateBoardVisible(true), testID: 'add-menu-board' },
        ]}
      />

      {/* Create Board: input at the top of a Sheet so it stays above the keyboard (UX-041). */}
      <Sheet
        visible={createBoardVisible}
        onClose={() => setCreateBoardVisible(false)}
        title="New board"
        footer={
          <Button label="Create" disabled={!newBoardName.trim() || !!newBoardProblem} onPress={handleCreateBoard} />
        }
      >
        <TextInput
          value={newBoardName}
          onChangeText={setNewBoardName}
          placeholder="Board name"
          autoCapitalize="words"
          placeholderTextColor={colors.homeMuted}
          accessibilityLabel="Board name"
          maxLength={BOARD_NAME_MAX}
          style={[s.modalInput, { color: colors.homeInk, borderColor: newBoardProblem ? colors.destructive : colors.homeLine, backgroundColor: colors.homeBackground }]}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={handleCreateBoard}
        />
        {newBoardProblem && (
          <Text accessibilityRole="alert" style={[s.inputError, { color: colors.destructive }]}>{newBoardProblem}</Text>
        )}
      </Sheet>

      {pinActions.sheet}
      {pinGrid && selection.active && !sidePanel && (
        <BulkSelectBar
          ids={selectedIds}
          onDone={selection.stop}
          bottomOffset={tabBarOffset(insets.bottom)}
          tabStatus={activeTab === 'traders' ? 'for_trade' : activeTab === 'iso' ? 'wanted' : undefined}
        />
      )}

      {/* Secondary owned-pin metadata filter and sort */}
      <Modal visible={allPinsFilterVisible} transparent animationType="slide" onRequestClose={() => setAllPinsFilterVisible(false)}>
        <View style={s.modalBackdrop}>
          <View style={[s.filterSheet, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <View style={s.filterSheetHeader}>
              <Text style={[s.modalTitle, { color: colors.homeInk, marginBottom: 0 }]}>Filter Pins</Text>
              <View style={s.filterHeaderActions}>
                {(Object.keys(pinFilters).length > 0 || allPinsSort !== 'recent') && (
                  <Button variant="text" label="Clear" accessibilityLabel="Clear filters and sort" onPress={() => { setPinFilters({}); setAllPinsSort('recent'); }} />
                )}
                <IconButton icon="x" accessibilityLabel="Close" onPress={() => setAllPinsFilterVisible(false)} />
              </View>
            </View>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.filterScrollContent}>
              {([
                ['character', 'Character'],
                ['series', 'Set / Series'],
                ['location', 'Park / Location'],
                ['year', 'Year'],
                ['brand', 'Brand'],
                ['edition', 'Edition'],
              ] as const).map(([key, label]) => {
                const options = metadataOptions[key];
                if (options.length === 0) return null;
                return (
                  <View key={key} style={s.filterSection}>
                    <Text style={[s.sheetSectionTitle, { color: colors.homeMuted }]}>{label}</Text>
                    <View style={s.sheetRowWrap}>
                      {options.map(option => {
                        const active = pinFilters[key] === option;
                        return (
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            key={option}
                            onPress={() => setPinFilters(current => {
                              const next = { ...current };
                              if (active) delete next[key];
                              else next[key] = option;
                              return next;
                            })}
                            style={[s.compactChip, {
                              backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                              borderColor: active ? colors.homeCoral : 'transparent',
                            }]}
                          >
                            <Text style={[s.compactChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{option}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                );
              })}
              <View style={s.filterSection}>
                <Text style={[s.sheetSectionTitle, { color: colors.homeMuted }]}>Sort by</Text>
                <View style={s.sheetRowWrap}>
                  {(['recent', 'name', 'year'] as const).map(option => {
                    const active = allPinsSort === option;
                    const label = option === 'recent' ? 'Recently Added' : option === 'name' ? 'Name' : 'Release date';
                    return (
                      <TouchableOpacity
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active }}
                        key={option}
                        onPress={() => setAllPinsSort(option)}
                        style={[s.compactChip, {
                          backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                          borderColor: active ? colors.homeCoral : 'transparent',
                        }]}
                      >
                        <Text style={[s.compactChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            </ScrollView>
            <Button
              label={`Show ${filteredOwnedPins.length} pin${filteredOwnedPins.length === 1 ? '' : 's'}`}
              onPress={() => setAllPinsFilterVisible(false)}
              style={s.applyBtn}
            />
          </View>
        </View>
      </Modal>

      {/* Filter / Sort Modal */}
      <ConfirmDialog
        visible={privateShare !== null}
        title="Your profile is private"
        message="Collectors can't find you while your profile is private. Make it public in Edit Profile, then share your list."
        confirmLabel="Edit Profile"
        cancelLabel="Not now"
        onConfirm={() => { setPrivateShare(null); router.push('/edit-profile'); }}
        onCancel={() => setPrivateShare(null)}
      />

      <WhatsIsoSheet
        visible={whatsIsoOpen}
        onClose={() => setWhatsIsoOpen(false)}
        isoCount={wantedPins.length}
        onFindTrades={() => router.push('/find-trades')}
        onFindPins={() => router.push('/search')}
      />

      {/* Boards sort (UX-067). */}
      <Sheet visible={boardSortVisible} onClose={() => setBoardSortVisible(false)} title="Sort boards">
        <View style={s.sheetRowWrap}>
          {(Object.keys(BOARD_SORT_LABELS) as BoardSort[]).map(opt => {
            const active = boardSort === opt;
            return (
              <TouchableOpacity
                key={opt}
                accessibilityRole="radio"
                accessibilityState={{ checked: active }}
                style={[s.sheetChip, {
                  backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                  borderColor: active ? colors.homeCoral : 'transparent',
                }]}
                onPress={() => { setBoardSort(opt); setBoardSortVisible(false); }}
              >
                <Text style={[s.sheetChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{BOARD_SORT_LABELS[opt]}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </Sheet>

      <Sheet
        visible={filterSheetTab !== null}
        onClose={() => setFilterSheetTab(null)}
        title={`${filterSheetTab === 'traders' ? 'For Trade' : filterSheetTab === 'iso' ? 'ISO' : filterSheetTab === 'sets' ? 'Sets' : 'Pins'} View Options`}
      >
        <View>
          {filterSheetTab === 'sets' ? (
            <>
              <Text style={[s.sheetSectionTitle, { color: colors.homeMuted }]}>Filter by Progress</Text>
              <View style={s.sheetRow}>
                {(['all', 'progress', 'complete'] as const).map(f => {
                  const active = setProgressFilter === f;
                  const label = f === 'all' ? 'All Sets' : f === 'progress' ? 'In Progress' : 'Completed';
                  return (
                    <TouchableOpacity
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active }}
                      key={f}
                      style={[s.sheetChip, {
                        backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                        borderColor: active ? colors.homeCoral : 'transparent'
                      }]}
                      onPress={() => setSetProgressFilter(f)}
                    >
                      <Text style={[s.sheetChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[s.sheetSectionTitle, { color: colors.homeMuted, marginTop: 20 }]}>Sort by</Text>
              <View style={s.sheetRowWrap}>
                {(['completion', 'name', 'year'] as const).map(sOpt => {
                  const active = setsSort === sOpt;
                  const label = sOpt === 'completion' ? 'Completion %' : sOpt === 'name' ? 'Name (A-Z)' : 'Year (Newest)';
                  return (
                    <TouchableOpacity
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active }}
                      key={sOpt}
                      style={[s.sheetChip, {
                        backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                        borderColor: active ? colors.homeCoral : 'transparent'
                      }]}
                      onPress={() => setSetsSort(sOpt)}
                    >
                      <Text style={[s.sheetChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          ) : (
            <>
              <Text style={[s.sheetSectionTitle, { color: colors.homeMuted }]}>Filter by Edition</Text>
              <View style={s.sheetRow}>
                {(['all', 'le', 'open'] as const).map(f => {
                  const active = filterSheetTab === 'traders' ? traderFilter === f : isoFilter === f;
                  const label = f === 'all' ? 'All' : f === 'le' ? 'Limited' : 'Open/Core';
                  return (
                    <TouchableOpacity
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active }}
                      key={f}
                      style={[s.sheetChip, {
                        backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                        borderColor: active ? colors.homeCoral : 'transparent'
                      }]}
                      onPress={() => {
                        if (filterSheetTab === 'traders') setTraderFilter(f);
                        else setIsoFilter(f);
                      }}
                    >
                      <Text style={[s.sheetChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[s.sheetSectionTitle, { color: colors.homeMuted, marginTop: 20 }]}>Sort by</Text>
              <View style={s.sheetRowWrap}>
                {(['recent', 'name', 'year'] as const).map(sOpt => {
                  const active = filterSheetTab === 'traders' ? traderSort === sOpt : isoSort === sOpt;
                  const label = sOpt === 'recent' ? 'Recently Added' : sOpt === 'name' ? 'Name (A-Z)' : 'Year (Newest)';
                  return (
                    <TouchableOpacity
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active }}
                      key={sOpt}
                      style={[s.sheetChip, {
                        backgroundColor: active ? colors.homeCoral + '15' : colors.homeAqua,
                        borderColor: active ? colors.homeCoral : 'transparent'
                      }]}
                      onPress={() => {
                        if (filterSheetTab === 'traders') setTraderSort(sOpt);
                        else setIsoSort(sOpt);
                      }}
                    >
                      <Text style={[s.sheetChipText, { color: active ? colors.homeCoral : colors.homeInk }]}>{label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </>
          )}
        </View>
      </Sheet>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  placesRow: { marginTop: spacing.md, marginBottom: spacing.md },
  // Grid and, on wide screens, the Organise panel side by side.
  deskRow: { flex: 1, flexDirection: 'row' },
  deskMain: { flex: 1 },
  headerContent: { paddingBottom: 8 },
  pageHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  pageTitle: { fontSize: 24, fontFamily: 'Inter_700Bold', letterSpacing: -0.5 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  contextualArea: { paddingBottom: 8 },
  statsRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 12 },
  statText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  statsRowWrap: { justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 0, columnGap: 8 },
  statCount: { flexShrink: 0 },
  // Right-aligned, on the count's line when there's room, else on its own.
  statActions: { flexDirection: 'row', gap: 4, marginLeft: 'auto' },
  photoGapsCard: { marginTop: 0, marginBottom: 12, marginHorizontal: 16 },
  listFooter: { marginTop: 8, marginHorizontal: -16 },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, marginHorizontal: 16, marginBottom: 12, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  linkRowIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  linkRowLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  linkRowDetail: { fontSize: 12, fontFamily: 'Inter_400Regular', marginTop: 1 },
  tabsRow: { paddingHorizontal: 16, marginBottom: 14 },
  summary: { marginHorizontal: 16 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  viewToggle: { flexDirection: 'row', borderRadius: 999, padding: 3 },
  viewToggleBtn: { width: 44, height: 36, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  sortBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingHorizontal: 4 },
  sortBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  backToBoards: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, paddingHorizontal: 12, alignSelf: 'flex-start' },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabText: { fontSize: 15 },
  tabHeader: { paddingBottom: 4 },
  tabHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, marginBottom: 12 },
  tabCount: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  iconStatBtn: { minHeight: 44, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, borderRadius: 8, backgroundColor: 'transparent' },
  iconStatBtnText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  selectionRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginHorizontal: 16, marginBottom: 8, paddingLeft: 12, borderRadius: 12 },
  controlsRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, marginBottom: 12 },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 44, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular', height: '100%' },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 44, borderRadius: 14 },
  addBtnText: { color: '#fff', fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  utilBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  flatListContent: { paddingHorizontal: 16 },
  gridRow: { gap: 12, justifyContent: 'flex-start' },
  pinGridRow: { gap: PIN_GRID_GUTTER, marginBottom: spacing.lg, justifyContent: 'flex-start' },
  boardsRow: { marginBottom: 4 },
  boardsRowTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', paddingHorizontal: 16, marginBottom: 8 },
  boardsRowContent: { paddingHorizontal: 16, gap: 8 },
  boardChip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, maxWidth: 200, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1 },
  boardChipText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', flexShrink: 1 },
  boardChipCount: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  groupCard: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', marginBottom: 12 },
  groupPreviewArea: {},
  groupEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  groupPreviewSingle: { width: '100%', height: '100%', resizeMode: 'cover' },
  groupPreviewGrid: { flexDirection: 'row', flexWrap: 'wrap', width: '100%', height: '100%' },
  groupPreviewSmall: { width: '50%', height: '50%', resizeMode: 'cover', borderWidth: 0.5 },
  groupPreviewHalf: { height: '100%' },
  groupCardBottom: { padding: 10, position: 'relative' },
  groupCardTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', marginBottom: 2 },
  groupCardSub: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  groupProgressTrack: { height: 4, borderRadius: 2, marginTop: 8, overflow: 'hidden' },
  groupProgressFill: { height: '100%', borderRadius: 2 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  modalTitle: { fontSize: 18, fontFamily: 'Inter_600SemiBold', marginBottom: 16 },
  inputError: { fontSize: 13, fontFamily: 'Inter_400Regular', marginTop: 6 },
  modalInput: { height: 44, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, fontSize: 15, fontFamily: 'Inter_400Regular' },
  sheetSectionTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 12 },
  sheetRow: { flexDirection: 'row', gap: 8 },
  sheetRowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sheetChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 22, borderWidth: 1 },
  sheetChipText: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  filterSheet: { maxHeight: '88%', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
  filterSheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  filterHeaderActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  filterScrollContent: { paddingBottom: 12 },
  filterSection: { marginTop: 14 },
  compactChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 22, borderWidth: 1 },
  compactChipText: { fontSize: 12, fontFamily: 'Inter_500Medium' },
  applyBtn: { marginTop: 6 },
  // 44 pt target that overhangs the 44 pt search box rather than growing it.
  inputClear: { marginRight: -spacing.md },
});
