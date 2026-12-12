import React, { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import * as Haptics from 'expo-haptics';
import { useColors } from '@/hooks/useColors';
import { ToastHost, useToast } from '@/components/ui/Toast';
import { useCollection } from '@/context/CollectionContext';
import { useBoards } from '@/context/BoardsContext';
import { getPinImageSource } from '@/utils/pinImage';
import { KeyboardAwareScrollViewCompat } from './KeyboardAwareScrollViewCompat';
import type { CollectionStatus } from '@/types/pin';
import type { Board } from '@/types/board';
import type { CataloguePin } from '@workspace/pin-repository';
import { PinImage } from '@/components/ui/PinImage';
import { YourPriceEditor } from '@/components/YourPriceEditor';
import { ISO_NOTE_MAX, perCopySplitsEnabled } from '@/utils/holding';

const STATUS_CONFIG: Array<{
  status: CollectionStatus;
  label: string;
  icon: keyof typeof Feather.glyphMap;
}> = [
  { status: 'owned', label: 'Owned', icon: 'check-circle' },
  { status: 'wanted', label: 'ISO', icon: 'bookmark' },
  { status: 'for_trade', label: 'For Trade', icon: 'repeat' },
];

const SHEET_PADDING = 20;
const BOARD_GAP = 10;
/** Two board cards per row; follows the live window width (rotation, iPad Split View). */
function boardCardWidth(windowWidth: number): number {
  return (windowWidth - SHEET_PADDING * 2 - BOARD_GAP) / 2;
}

interface QuickAddSheetProps {
  /** Pin to act on. Sheet is hidden when null. */
  pin: CataloguePin | null;
  onClose: () => void;
  /** Called when this pin is saved to a list (Owned, For Trade or ISO). */
  onAdded?: (pinId: string, status: CollectionStatus) => void;
}

/**
 * One consistent "save this pin" moment used from search results, scan
 * matches, set pages and the catalogue: pick a status, optionally drop the
 * pin onto a board, then jump straight to the collection — all without
 * leaving the current screen.
 */
export function QuickAddSheet({ pin, onClose, onAdded }: QuickAddSheetProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { getEntry, setStatus, adjustQuantity, restoreEntry, setIso, setForTrade, removeCopy, perCopy } = useCollection();
  // Split counts (#1098 part 2b): only when this build and the server allow them.
  const splits = perCopySplitsEnabled() && perCopy;
  // Copies − on a pin with both kept and For Trade copies asks which one.
  const [copyChoice, setCopyChoice] = useState(false);
  // Private ISO note (never shown publicly; maintainer decision, 11 Dec).
  const [noteDraft, setNoteDraft] = useState('');
  const { customBoards, createBoard, addPinToBoard, removePinFromBoard, getBoardPins } = useBoards();

  const [creatingBoard, setCreatingBoard] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  // A board tap that arrived before the pin was Owned/For Trade — boards can
  // only hold pins the collector has (see BoardsContext.addPinToBoard), so we
  // mark it Owned first and add it to the board once that status change has
  // actually landed (setStatus's state update isn't visible synchronously).
  const [pendingBoardId, setPendingBoardId] = useState<string | null>(null);

  const toast = useToast();
  // Undo runs seconds later, possibly after the sheet closed: always use the
  // latest mutations rather than the ones captured when the toast was shown.
  const latest = useRef({ setStatus, addPinToBoard, removePinFromBoard, restoreEntry });
  latest.current = { setStatus, addPinToBoard, removePinFromBoard, restoreEntry };

  const entry = pin ? getEntry(pin.id) : undefined;
  const currentStatus: CollectionStatus = entry?.status ?? 'none';
  const isKept = currentStatus === 'owned' || currentStatus === 'for_trade';
  const copies = entry?.quantity ?? 1;
  const boardCount = pin && isKept ? customBoards.filter(b => b.pinIds.includes(pin.id)).length : 0;

  // Status as of the last tap, ahead of the re-render, so rapid taps compare
  // against what was just chosen (collection-mutation-ordering.md).
  const statusRef = useRef(currentStatus);
  useEffect(() => { statusRef.current = currentStatus; }, [currentStatus, pin?.id]);
  useEffect(() => { setCopyChoice(false); }, [pin?.id, entry?.owned, entry?.forTrade]);
  useEffect(() => { setNoteDraft(entry?.isoNote ?? ''); }, [pin?.id, entry?.isoNote]);
  const saveNote = () => {
    if (!pin || !entry?.iso) return;
    if (noteDraft.trim() === (entry.isoNote ?? '')) return;
    setIso(pin.id, true, noteDraft);
  };

  // In-sheet confirmation (not Alert: its callbacks don't run on Expo web).
  const [confirm, setConfirm] = useState<null | 'remove' | 'toIso'>(null);
  useEffect(() => { setConfirm(null); }, [pin?.id]);

  useEffect(() => {
    if (!pendingBoardId || !pin || !isKept) return;
    addPinToBoard(pendingBoardId, pin.id);
    setPendingBoardId(null);
  }, [pendingBoardId, pin, isKept, addPinToBoard]);

  // Storybook tokens (UX-038b, #151), kept as one object for the sheet's parts.
  const t = {
    sheetBg: colors.homeBackground,
    border: colors.homeLine,
    fg: colors.homeInk,
    muted: colors.homeMuted,
    primary: colors.homeCoral,
    primaryFg: colors.homeSurface,
    secondary: colors.homeAqua,
    card: colors.homeSurface,
    radius: 16,
  };

  const statusColor = (s: CollectionStatus) =>
    s === 'owned' ? colors.owned : s === 'wanted' ? colors.wanted : colors.forTrade;

  /** Apply a status change with a toast whose Undo restores the exact previous entry. */
  const applyStatus = (next: CollectionStatus) => {
    if (!pin) return;
    const previous = statusRef.current;
    const snapshot = entry ? { ...entry } : undefined;
    const pinId = pin.id;
    setStatus(pinId, next);
    statusRef.current = next;
    setConfirm(null);
    if (next !== 'none') onAdded?.(pinId, next);
    toast.show({
      message: statusChangeMessage(previous, next),
      // Status, copies and board membership all come back (boards keep their
      // references to pins that are temporarily not owned).
      action: { label: 'Undo', onPress: () => latest.current.restoreEntry(pinId, snapshot) },
    });
  };

  const handleStatus = (s: CollectionStatus) => {
    if (!pin) return;
    // Radio group: tapping the selected status never removes the pin. Removing is its own action.
    if (s === statusRef.current) return;
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (dropsCopies(statusRef.current, s, copies)) {
      setConfirm('toIso');
      return;
    }
    applyStatus(s);
  };

  const handleToggleBoard = (boardId: string) => {
    if (!pin) return;
    if (Platform.OS !== 'web') Haptics.selectionAsync();
    const board = customBoards.find(b => b.id === boardId);
    if (!board) return;
    const pinId = pin.id;
    if (board.pinIds.includes(pin.id)) {
      removePinFromBoard(boardId, pin.id);
      toast.show({
        message: `Removed from ${board.name}`,
        action: { label: 'Undo', onPress: () => latest.current.addPinToBoard(boardId, pinId) },
      });
      return;
    }
    if (!isKept) {
      // Tapping a board is the collector saying "I have this" — mark it
      // Owned automatically rather than silently failing to add it.
      setStatus(pin.id, 'owned');
      onAdded?.(pin.id, 'owned');
      setPendingBoardId(boardId);
      toast.show({ message: `Marked as Owned and added to ${board.name}` });
      return;
    }
    addPinToBoard(boardId, pin.id);
    toast.show({
      message: `Added to ${board.name}`,
      action: { label: 'Undo', onPress: () => latest.current.removePinFromBoard(boardId, pinId) },
    });
  };

  const handleCreateAndAdd = () => {
    const name = newBoardName.trim();
    if (!name || !pin) return;
    Keyboard.dismiss();
    const board = createBoard(name);
    if (isKept) {
      addPinToBoard(board.id, pin.id);
    } else {
      // Same as tapping an existing board: creating a board for this pin
      // means "I have it", so mark it Owned and add it once that lands.
      setStatus(pin.id, 'owned');
      onAdded?.(pin.id, 'owned');
      setPendingBoardId(board.id);
    }
    toast.show({
      message: isKept ? `Created ${board.name} and added this pin` : `Created ${board.name} · marked as Owned`,
    });
    setCreatingBoard(false);
    setNewBoardName('');
  };

  const close = () => {
    Keyboard.dismiss();
    setCreatingBoard(false);
    setNewBoardName('');
    onClose();
  };

  const goToCollection = () => {
    close();
    router.push('/(tabs)/collection');
  };

  return (
    <Modal visible={!!pin} animationType="slide" transparent onRequestClose={close}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={close} />
      {pin && (
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: t.sheetBg,
              borderTopColor: t.border,
              paddingBottom: insets.bottom,
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: t.border }]} />
          <TouchableOpacity
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={6}
            style={[styles.closeBtn, { backgroundColor: t.secondary }]}
          >
            <Feather name="x" size={16} color={t.fg} />
          </TouchableOpacity>

          {/* Pin summary — static, not part of the scroll */}
          <View style={styles.pinRow}>
            <PinImage
              source={getPinImageSource(pin)}
              style={[styles.pinImage, { backgroundColor: t.secondary, borderRadius: 10 }]}
            />
            <View style={styles.pinInfo}>
              <Text style={[styles.pinTitle, { color: t.fg }]} numberOfLines={2}>
                {pin.title}
              </Text>
              {pin.collection ? (
                <Text style={[styles.pinMeta, { color: t.muted }]} numberOfLines={1}>
                  {pin.collection}
                </Text>
              ) : null}
            </View>
          </View>

          <KeyboardAwareScrollViewCompat
            style={styles.scroll}
            bottomOffset={90}
            showsVerticalScrollIndicator={false}
            onScrollBeginDrag={() => Keyboard.dismiss()}
          >
            {/* Status buttons */}
            <View style={styles.statusRow}>
              {STATUS_CONFIG.map(({ status, label, icon }) => {
                const active = currentStatus === status;
                return (
                  <TouchableOpacity
                    key={status}
                    onPress={() => handleStatus(status)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`Mark as ${label}`}
                    style={[
                      styles.statusBtn,
                      {
                        backgroundColor: active ? statusColor(status) : t.secondary,
                        borderRadius: t.radius,
                      },
                    ]}
                  >
                    <Feather name={icon} size={16} color={active ? t.primaryFg : t.muted} />
                    <Text
                      style={[
                        styles.statusLabel,
                        { color: active ? t.primaryFg : t.muted },
                      ]}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {isKept && (
              <View style={[styles.quantityRow, { borderColor: t.border }]}>
                <View style={styles.quantityCopy}>
                  <Text style={[styles.quantityTitle, { color: t.fg }]}>Copies</Text>
                  <Text style={[styles.quantityHint, { color: t.muted }]}>
                    How many of this pin you have
                  </Text>
                </View>
                <View style={styles.quantityControls}>
                  <TouchableOpacity
                    onPress={() => {
                      if (!pin) return;
                      const ft = entry?.forTrade ?? 0;
                      const owned = entry?.owned ?? entry?.quantity ?? 1;
                      if (splits && ft > 0 && ft < owned) { setCopyChoice(true); return; }
                      adjustQuantity(pin.id, -1);
                    }}
                    disabled={(entry?.quantity ?? 1) <= 1}
                    accessibilityLabel="Decrease quantity"
                    style={[styles.quantityButton, { backgroundColor: t.secondary }]}
                  >
                    <Feather name="minus" size={16} color={(entry?.quantity ?? 1) <= 1 ? t.muted : t.fg} />
                  </TouchableOpacity>
                  <Text style={[styles.quantityValue, { color: t.fg }]}>
                    {entry?.quantity ?? 1}
                  </Text>
                  <TouchableOpacity
                    onPress={() => pin && adjustQuantity(pin.id, 1)}
                    accessibilityLabel="Increase quantity"
                    style={[styles.quantityButton, { backgroundColor: t.secondary }]}
                  >
                    <Feather name="plus" size={16} color={t.fg} />
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Which copy goes (#1098 part 2b): inline, two taps, no modal. */}
            {splits && copyChoice && pin && (
              <View style={[styles.copyChoice, { borderColor: t.border }]} accessibilityRole="radiogroup" accessibilityLabel="Which copy to remove">
                <Text style={[styles.quantityHint, { color: t.muted }]}>Which copy?</Text>
                {([['kept', 'A kept copy'], ['for_trade', 'A For Trade copy']] as const).map(([kind, label]) => (
                  <TouchableOpacity
                    key={kind}
                    onPress={() => { removeCopy(pin.id, kind); setCopyChoice(false); }}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${label.toLowerCase()}`}
                    style={[styles.choiceBtn, { backgroundColor: t.secondary, borderRadius: t.radius }]}
                  >
                    <Text style={[styles.choiceLabel, { color: t.fg }]}>{label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {/* For Trade copies (#1098 part 2b): 0..copies; the rest are kept. */}
            {splits && isKept && pin && (
              <View style={[styles.quantityRow, { borderColor: t.border }]}>
                <View style={styles.quantityCopy}>
                  <Text style={[styles.quantityTitle, { color: t.fg }]}>For Trade</Text>
                  <Text style={[styles.quantityHint, { color: t.muted }]}>
                    {`Copies you'd trade · ${Math.max(0, (entry?.owned ?? 1) - (entry?.forTrade ?? 0))} kept`}
                  </Text>
                </View>
                <View style={styles.quantityControls}>
                  <TouchableOpacity
                    onPress={() => setForTrade(pin.id, (entry?.forTrade ?? 0) - 1)}
                    disabled={(entry?.forTrade ?? 0) <= 0}
                    accessibilityLabel="Fewer copies for trade"
                    style={[styles.quantityButton, { backgroundColor: t.secondary }]}
                  >
                    <Feather name="minus" size={16} color={(entry?.forTrade ?? 0) <= 0 ? t.muted : t.fg} />
                  </TouchableOpacity>
                  <Text style={[styles.quantityValue, { color: t.fg }]}>{entry?.forTrade ?? 0}</Text>
                  <TouchableOpacity
                    onPress={() => setForTrade(pin.id, (entry?.forTrade ?? 0) + 1)}
                    disabled={(entry?.forTrade ?? 0) >= (entry?.owned ?? 1)}
                    accessibilityLabel="More copies for trade"
                    style={[styles.quantityButton, { backgroundColor: t.secondary }]}
                  >
                    <Feather name="plus" size={16} color={(entry?.forTrade ?? 0) >= (entry?.owned ?? 1) ? t.muted : t.fg} />
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Owned + ISO (#1098): keep the copies and stay on the ISO while
                hunting an upgrade. Not offered with For Trade copies. */}
            {currentStatus === 'owned' && pin && perCopy && (
              <View style={[styles.quantityRow, { borderColor: t.border }]}>
                <View style={styles.quantityCopy}>
                  <Text style={[styles.quantityTitle, { color: t.fg }]}>Also on your ISO</Text>
                  <Text style={[styles.quantityHint, { color: t.muted }]}>
                    Keep your copies and look for an upgrade
                  </Text>
                </View>
                <Switch
                  value={!!entry?.iso}
                  onValueChange={on => { Haptics.selectionAsync(); setIso(pin.id, on); }}
                  accessibilityLabel="Also on your ISO"
                  trackColor={{ false: colors.homeAqua, true: colors.homeCoral }}
                  thumbColor={colors.homeSurface}
                />
              </View>
            )}

            {/* Private ISO note, e.g. the upgrade being hunted (#1098). */}
            {pin && perCopy && entry?.iso && (
              <View style={[styles.quantityRow, styles.noteRow, { borderColor: t.border }]}>
                <Text style={[styles.quantityTitle, { color: t.fg }]}>ISO note</Text>
                <Text style={[styles.quantityHint, { color: t.muted }]}>Only you see this</Text>
                <TextInput
                  value={noteDraft}
                  onChangeText={setNoteDraft}
                  onEndEditing={saveNote}
                  onSubmitEditing={saveNote}
                  onBlur={saveNote}
                  maxLength={ISO_NOTE_MAX}
                  placeholder="e.g. the LE version"
                  placeholderTextColor={t.muted}
                  returnKeyType="done"
                  accessibilityLabel="ISO note, only you see this"
                  style={[styles.noteInput, { color: t.fg, backgroundColor: t.secondary, borderRadius: t.radius }]}
                />
              </View>
            )}

            {/* Your price (CV-03, #514): renders nothing until prices are available. */}
            {isKept && pin && (
              <View style={[styles.quantityRow, styles.priceRow, { borderColor: t.border }]}>
                <YourPriceEditor pinId={pin.id} />
              </View>
            )}

            {confirm && (
              <View
                style={[styles.confirmCard, { borderColor: t.border, backgroundColor: t.card, borderRadius: t.radius }]}
                accessibilityLiveRegion="polite"
              >
                <Text style={[styles.confirmTitle, { color: t.fg }]}>
                  {confirm === 'remove'
                    ? currentStatus === 'wanted' ? 'Remove from your ISO?' : 'Remove from your collection?'
                    : 'Move to your ISO?'}
                </Text>
                <Text style={[styles.confirmBody, { color: t.muted }]}>
                  {removalConsequence(confirm, currentStatus, copies, boardCount)}
                </Text>
                <View style={styles.confirmActions}>
                  <TouchableOpacity
                    onPress={() => setConfirm(null)}
                    accessibilityRole="button"
                    style={[styles.confirmBtn, { borderColor: t.border }]}
                  >
                    <Text style={[styles.confirmBtnLabel, { color: t.fg }]}>Cancel</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => applyStatus(confirm === 'remove' ? 'none' : 'wanted')}
                    accessibilityRole="button"
                    style={[styles.confirmBtn, { borderColor: colors.destructive, backgroundColor: colors.destructive }]}
                  >
                    <Text style={[styles.confirmBtnLabel, { color: '#fff' }]}>
                      {confirm === 'remove' ? 'Remove' : 'Move to ISO'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {currentStatus !== 'none' && !confirm && (
              <TouchableOpacity
                onPress={() => setConfirm('remove')}
                accessibilityRole="button"
                accessibilityLabel={currentStatus === 'wanted' ? 'Remove from your ISO' : 'Remove from my collection'}
                style={styles.removeLink}
              >
                <Feather name="trash-2" size={14} color={colors.destructive} />
                <Text style={[styles.removeLinkLabel, { color: colors.destructive }]}>
                  {currentStatus === 'wanted' ? 'Remove from your ISO' : 'Remove from my collection'}
                </Text>
              </TouchableOpacity>
            )}

            {/* Boards — the main experience */}
            <View style={styles.boardsHead}>
              <Text style={[styles.boardsHeading, { color: t.muted }]}>YOUR BOARDS</Text>
              {!creatingBoard && (
                <TouchableOpacity onPress={() => setCreatingBoard(true)} activeOpacity={0.75} style={styles.newBoardTrigger}>
                  <Feather name="plus" size={13} color={t.primary} />
                  <Text style={[styles.newBoardTriggerLabel, { color: t.primary }]}>New Board</Text>
                </TouchableOpacity>
              )}
            </View>
            {!isKept && (
              <Text style={[styles.boardsHint, { color: t.muted }]}>
                Tap a board below to add this pin — we'll mark it Owned for you.
              </Text>
            )}

            {creatingBoard && (
              <View style={[styles.newBoardForm, { backgroundColor: t.secondary, borderRadius: t.radius }]}>
                <TextInput
                  value={newBoardName}
                  onChangeText={setNewBoardName}
                  placeholder="Board name…"
                  autoCapitalize="words"
                  placeholderTextColor={t.muted}
                  style={[styles.newBoardInput, { color: t.fg }]}
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={handleCreateAndAdd}
                />
                <TouchableOpacity
                  onPress={() => { setCreatingBoard(false); setNewBoardName(''); Keyboard.dismiss(); }}
                  style={styles.newBoardCancel}
                  activeOpacity={0.75}
                >
                  <Feather name="x" size={16} color={t.muted} />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleCreateAndAdd}
                  disabled={!newBoardName.trim()}
                  activeOpacity={0.85}
                  style={[
                    styles.newBoardCreate,
                    { backgroundColor: newBoardName.trim() ? t.primary : t.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.newBoardCreateLabel,
                      { color: newBoardName.trim() ? t.primaryFg : t.muted },
                    ]}
                  >
                    Create
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {customBoards.length === 0 && !creatingBoard ? (
              <Text style={[styles.emptyBoards, { color: t.muted }]}>
                No boards yet — create one to start organising your collection.
              </Text>
            ) : (
              <View style={styles.boardGrid}>
                {customBoards.map(board => (
                  <BoardCard
                    key={board.id}
                    board={board}
                    pins={getBoardPins(board).slice(0, 4)}
                    selected={board.pinIds.includes(pin.id)}
                    onPress={() => handleToggleBoard(board.id)}
                    t={t}
                  />
                ))}
              </View>
            )}
          </KeyboardAwareScrollViewCompat>

          <KeyboardStickyView offset={{ closed: 0, opened: Platform.OS === 'ios' ? 8 : 0 }}>
            <View style={[styles.footer, { backgroundColor: t.sheetBg, paddingBottom: Math.max(insets.bottom, 16) }]}>
              {currentStatus !== 'none' && (
                <TouchableOpacity
                  onPress={goToCollection}
                  activeOpacity={0.8}
                  style={[
                    styles.footerBtn,
                    { borderColor: t.border, backgroundColor: t.card, borderRadius: t.radius },
                  ]}
                >
                  <Text style={[styles.footerBtnLabel, { color: t.fg }]}>View Collection</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={close}
                activeOpacity={0.85}
                style={[
                  styles.footerBtn,
                  { backgroundColor: t.primary, borderRadius: t.radius },
                ]}
              >
                <Text style={[styles.footerBtnLabel, { color: t.primaryFg }]}>Close</Text>
              </TouchableOpacity>
            </View>
          </KeyboardStickyView>
        </View>
      )}
      {/* On iOS the sheet covers the root toast; draw it inside the sheet instead. */}
      <ToastHost placement="top" />
    </Modal>
  );
}

// ─── Board card ───────────────────────────────────────────────────────────────

type Tokens = {
  sheetBg: string; border: string; fg: string; muted: string;
  primary: string; primaryFg: string; secondary: string; card: string; radius: number;
};

function BoardCard({ board, pins, selected, onPress, t }: {
  board: Board;
  pins: CataloguePin[];
  selected: boolean;
  onPress: () => void;
  t: Tokens;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const cells = [0, 1, 2, 3].map(i => pins[i] ?? null);
  const hasAny = pins.length > 0;

  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={board.name}
      accessibilityState={{ selected }}
      style={[styles.boardCard, { width: boardCardWidth(windowWidth), backgroundColor: t.card, borderColor: selected ? t.primary : t.border }]}
    >
      <View style={styles.mosaic}>
        {hasAny ? (
          cells.map((cellPin, i) => (
            <View key={i} style={[styles.mosaicCell, { backgroundColor: t.secondary, borderColor: t.card }]}>
              {cellPin && <PinImage source={getPinImageSource(cellPin)} style={styles.mosaicImage} contentFit="contain" />}
            </View>
          ))
        ) : (
          <View style={[styles.mosaicEmpty, { backgroundColor: t.secondary }]}>
            <Feather name="grid" size={22} color={t.muted} />
          </View>
        )}
        {selected && (
          <View style={[styles.boardCheck, { backgroundColor: t.primary }]}>
            <Feather name="check" size={12} color={t.primaryFg} />
          </View>
        )}
      </View>
      <Text numberOfLines={1} style={[styles.boardName, { color: t.fg }]}>{board.name}</Text>
      <Text style={[styles.boardMeta, { color: t.muted }]}>{board.pinIds.length} pin{board.pinIds.length !== 1 ? 's' : ''}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    paddingHorizontal: SHEET_PADDING,
    paddingTop: 8,
    maxHeight: '85%',
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: 6,
  },
  closeBtn: {
    position: 'absolute',
    top: 12,
    right: SHEET_PADDING,
    // 32 pt + 6 pt hitSlop each side = 44 pt target.
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // paddingRight keeps two-line titles clear of the close button (32 pt + gap).
  pinRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8, marginBottom: 14, paddingRight: 52 },
  pinImage: { width: 52, height: 52 },
  pinInfo: { flex: 1, gap: 2 },
  pinTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold', lineHeight: 19 },
  pinMeta: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  scroll: { flexGrow: 0 },
  statusRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  statusBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
  },
  statusLabel: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  confirmCard: { borderWidth: 1, padding: 14, gap: 6, marginBottom: 16 },
  confirmTitle: { fontSize: 15, fontFamily: 'Inter_700Bold' },
  confirmBody: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  confirmActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  confirmBtn: { flex: 1, minHeight: 44, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  confirmBtnLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  removeLink: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 44, marginTop: -6, marginBottom: 8 },
  removeLinkLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  quantityRow: {
    minHeight: 58,
    marginBottom: 16,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
  },
  priceRow: { flexDirection: 'column', alignItems: 'stretch' },
  quantityCopy: { flex: 1 },
  noteRow: { flexDirection: 'column', alignItems: 'stretch', gap: 2 },
  noteInput: { marginTop: 8, minHeight: 44, paddingHorizontal: 12, fontSize: 14, fontFamily: 'Inter_400Regular' },
  copyChoice: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1, flexWrap: 'wrap' },
  choiceBtn: { paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, justifyContent: 'center' },
  choiceLabel: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  quantityTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  quantityHint: { fontSize: 11, fontFamily: 'Inter_400Regular', marginTop: 2 },
  quantityControls: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  quantityButton: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  quantityValue: { minWidth: 20, textAlign: 'center', fontSize: 16, fontFamily: 'Inter_700Bold' },
  boardsHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  boardsHeading: {
    fontSize: 11,
    fontFamily: 'Inter_700Bold',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  boardsHint: { fontSize: 11.5, fontFamily: 'Inter_400Regular', lineHeight: 15, marginBottom: 10, marginTop: -2 },
  newBoardTrigger: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4, paddingHorizontal: 2 },
  newBoardTriggerLabel: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  newBoardForm: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, marginBottom: 14 },
  newBoardInput: { flex: 1, fontSize: 14, fontFamily: 'Inter_400Regular', paddingHorizontal: 8, paddingVertical: 6 },
  newBoardCancel: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  newBoardCreate: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10 },
  newBoardCreateLabel: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  emptyBoards: { fontSize: 13, fontFamily: 'Inter_400Regular', paddingVertical: 16, textAlign: 'center' },
  boardGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: BOARD_GAP, paddingBottom: 8 },
  boardCard: { borderWidth: 1.5, borderRadius: 16, padding: 8 },
  mosaic: { width: '100%', aspectRatio: 1, flexDirection: 'row', flexWrap: 'wrap', borderRadius: 10, overflow: 'hidden', position: 'relative' },
  mosaicCell: { width: '50%', height: '50%', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  mosaicImage: { width: '100%', height: '100%' },
  mosaicEmpty: { width: '100%', height: '100%', borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  boardCheck: { position: 'absolute', top: 6, right: 6, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  boardName: { fontSize: 13, fontFamily: 'Inter_600SemiBold', marginTop: 8 },
  boardMeta: { fontSize: 11, fontFamily: 'Inter_400Regular', marginTop: 1 },
  footer: { flexDirection: 'row', gap: 10, paddingTop: 12 },
  footerBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 13,
    borderWidth: StyleSheet.hairlineWidth,
  },
  footerBtnLabel: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
});

const STATUS_WORDS: Record<Exclude<CollectionStatus, 'none'>, string> = {
  owned: 'Owned',
  wanted: 'ISO',
  for_trade: 'For Trade',
};

/** Toast copy for a status change (glossary: docs/design/glossary.md). */
export function statusChangeMessage(previous: CollectionStatus, next: CollectionStatus): string {
  const kept = (st: CollectionStatus) => st === 'owned' || st === 'for_trade';
  if (next === 'none') return previous === 'wanted' ? 'Removed from your ISO' : 'Removed from your collection';
  if (next === 'wanted') return kept(previous) ? 'Moved to your ISO' : 'Added to your ISO';
  return previous === 'none' || previous === 'wanted'
    ? `Added to your collection as ${STATUS_WORDS[next]}`
    : `Marked as ${STATUS_WORDS[next]}`;
}

/** Owned/For Trade ×N → ISO drops copies: confirm first (a single copy just gets Undo). */
export function dropsCopies(previous: CollectionStatus, next: CollectionStatus, copies: number): boolean {
  return (previous === 'owned' || previous === 'for_trade') && next === 'wanted' && copies > 1;
}

/** One-line consequence shown in the in-sheet confirmation. */
export function removalConsequence(
  kind: 'remove' | 'toIso',
  status: CollectionStatus,
  copies: number,
  boards: number,
): string {
  const kept = status === 'owned' || status === 'for_trade';
  const copiesText = copies > 1 ? `×${copies} copies` : 'this pin';
  const boardsText = boards > 0 ? ` and it leaves ${boards} board${boards === 1 ? '' : 's'}` : '';
  if (kind === 'toIso') return `You'll no longer own ${copiesText}${boardsText}. You can undo this.`;
  if (!kept) return 'It comes off your ISO. You can undo this.';
  return `You'll no longer own ${copiesText}${boardsText}. You can undo this.`;
}
