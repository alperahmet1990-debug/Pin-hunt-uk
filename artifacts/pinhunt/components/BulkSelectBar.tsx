/**
 * Bulk actions for a selection of pins (UX-017, #132): Owned · For Trade ·
 * ISO · Add to board · Remove, pinned to the bottom of a collection or board
 * grid in select mode.
 *
 * Status changes go through `setStatuses` (one state update, one batched
 * sync) and Undo puts every pin back exactly as it was via
 * `restoreEntries`. Moving owned pins to ISO and removing ask first, in-app
 * (not Alert: memory expo-web-action-confirmations). On a board, Remove
 * takes the pins off that board only.
 */
import React, { useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useCollection } from '@/context/CollectionContext';
import { useBoards } from '@/context/BoardsContext';
import { useToast } from '@/components/ui/Toast';
import { Sheet } from '@/components/ui/Sheet';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { radius, spacing } from '@/constants/theme';
import type { CollectionStatus } from '@/types/pin';
import { WEB_TAB_BAR_HEIGHT } from '@/utils/tabBarSpace';
import { Button } from '@/components/ui/Button';
import { EMPTY_HOLDING, holdingOf, isOnIso, perCopySplitsEnabled, sameHolding, type Holding } from '@/utils/holding';

type BulkStatus = 'owned' | 'for_trade' | 'wanted';

const pinsWord = (n: number) => `${n} ${n === 1 ? 'pin' : 'pins'}`;

/** Toast copy for a bulk status change (glossary: Owned / ISO / For Trade). */
export function bulkStatusMessage(status: BulkStatus, n: number, keepsCopies = false): string {
  if (status === 'wanted') return `${keepsCopies ? 'Added' : 'Moved'} ${pinsWord(n)} to your ISO`;
  return `Marked ${pinsWord(n)} as ${status === 'owned' ? 'Owned' : 'For Trade'}`;
}

/** Toast copy when every selected pin already has the chosen status. */
export function bulkAlreadyMessage(status: BulkStatus, n: number): string {
  const all = n === 1 ? 'This pin is' : n === 2 ? 'Both pins are' : `All ${n} pins are`;
  if (status === 'wanted') return `${all} already in your ISO`;
  return `${all} already ${status === 'owned' ? 'Owned' : 'For Trade'}`;
}

interface BulkSelectBarProps {
  /** Selected pin ids, in display order. */
  ids: string[];
  /** Called after an action is applied (the screen leaves select mode). */
  onDone: () => void;
  /** On a board, Remove means "take off this board". */
  boardId?: string;
  /** Space below the bar (e.g. the tab bar). */
  bottomOffset?: number;
  /**
   * The status the screen is already filtered to (the For Trade or ISO tab).
   * Its own action is hidden, and on ISO so is Board: boards hold pins you have.
   */
  tabStatus?: 'for_trade' | 'wanted';
}

/**
 * The bulk actions themselves, shared by the phone's bottom bar and the
 * iPad's side panel (CollectionDeskPanel) so both behave identically: one
 * setStatuses call, Undo, and the same confirmations. Render `dialogs`
 * once wherever the actions are used.
 */
export function useBulkActions({ ids, onDone, boardId }: { ids: string[]; onDone: () => void; boardId?: string }) {
  const colors = useColors();
  const { getEntry, setStatuses, setHoldings, restoreEntries, perCopy } = useCollection();
  const { customBoards, addPinsToBoard, removePinsFromBoard } = useBoards();
  const toast = useToast();
  const [confirm, setConfirm] = useState<null | 'iso' | 'remove' | 'for_trade_copies'>(null);

  const n = ids.length;
  const disabled = n === 0;
  const keptCount = ids.filter(id => {
    const s = getEntry(id)?.status;
    return s === 'owned' || s === 'for_trade';
  }).length;

  const snapshot = () => ids.map(id => {
    const entry = getEntry(id);
    return [id, entry ? { ...entry } : undefined] as [string, ReturnType<typeof getEntry>];
  });

  const applyStatus = (status: CollectionStatus, message: string, targets: string[] = ids) => {
    const before = snapshot();
    setStatuses(targets, status);
    toast.show({ message, action: { label: 'Undo', onPress: () => restoreEntries(before) } });
    setConfirm(null);
    onDone();
  };

  // Only pins whose status would change: "Marked 3 as For Trade" on pins
  // that were already For Trade would be noise, and Undo would have nothing to do.
  // With per-copy holdings, ISO means "on the ISO" (Owned + ISO included).
  // With split counts, a pin is For Trade already only when every copy is.
  const splits = perCopySplitsEnabled() && perCopy;
  const changing = (status: BulkStatus) => ids.filter(id => {
    if (status === 'wanted' && perCopy) return !isOnIso(getEntry(id));
    if (status === 'for_trade' && splits) {
      const h = holdingOf(getEntry(id));
      return !h || h.forTrade === 0 || h.forTrade < h.owned;
    }
    return getEntry(id)?.status !== status;
  });

  /** Holdings with Undo: the per-copy counterpart of applyStatus. */
  const applyHoldings = (items: Array<[string, Holding]>, message: string) => {
    const before = snapshot();
    setHoldings(items);
    toast.show({ message, action: { label: 'Undo', onPress: () => restoreEntries(before) } });
    setConfirm(null);
    onDone();
  };

  // Per-copy ISO (#1098): pins keep their copies. For Trade copies come off
  // For Trade first (ISO + For Trade on one pin isn't allowed).
  const isoTargets = () => changing('wanted');
  const onTradeCount = () => isoTargets().filter(id => (holdingOf(getEntry(id))?.forTrade ?? 0) > 0).length;
  const applyIsoKeepingCopies = () => {
    const targets = isoTargets();
    applyHoldings(
      targets.map(id => [id, { ...(holdingOf(getEntry(id)) ?? EMPTY_HOLDING), forTrade: 0, iso: true }]),
      bulkStatusMessage('wanted', targets.length, true),
    );
  };

  const forTradeItems = (targets: string[], forTrade: (owned: number) => number) =>
    targets.map((id): [string, Holding] => {
      const owned = Math.max(1, holdingOf(getEntry(id))?.owned ?? 0);
      return [id, { owned, forTrade: forTrade(owned), iso: false, isoNote: null }];
    });

  // "All copies": split pins too. Not setStatuses: its legacy rule keeps an
  // existing split as it is.
  const applyAllCopies = () => {
    const items = forTradeItems(changing('for_trade'), owned => owned);
    applyHoldings(items, bulkStatusMessage('for_trade', items.length));
  };

  // "One each": exactly one copy of every selected pin For Trade, the rest
  // kept, also on pins that had more copies For Trade.
  const applyOneEach = () => {
    const items = forTradeItems(ids, () => 1).filter(([id, h]) => !sameHolding(h, holdingOf(getEntry(id))));
    if (items.length === 0) {
      toast.show({ message: n === 1 ? 'This pin already has one copy For Trade' : `All ${n} pins already have one copy For Trade` });
      setConfirm(null);
      return;
    }
    applyHoldings(items, `Marked one copy each of ${pinsWord(items.length)} as For Trade`);
  };

  const chooseStatus = (status: BulkStatus) => {
    if (disabled) return;
    const targets = changing(status);
    if (targets.length === 0) { toast.show({ message: bulkAlreadyMessage(status, n) }); return; }
    if (status === 'wanted' && perCopy) {
      // Copies are kept; ask only when pins would come off For Trade.
      if (onTradeCount() > 0) { setConfirm('iso'); return; }
      applyIsoKeepingCopies();
      return;
    }
    // Owned/For Trade → ISO drops ownership and copies: ask first.
    if (status === 'wanted' && keptCount > 0) { setConfirm('iso'); return; }
    // Split counts: with more than one copy, all of them or one each?
    if (status === 'for_trade' && splits
      && ids.some(id => (holdingOf(getEntry(id))?.owned ?? 0) > 1)) { setConfirm('for_trade_copies'); return; }
    applyStatus(status, bulkStatusMessage(status, targets.length), targets);
  };

  const remove = () => {
    if (boardId) {
      const removed = [...ids];
      removePinsFromBoard(boardId, removed);
      toast.show({
        message: `Removed ${pinsWord(n)} from this board`,
        action: { label: 'Undo', onPress: () => addPinsToBoard(boardId, removed) },
      });
      setConfirm(null);
      onDone();
      return;
    }
    applyStatus('none', `Removed ${pinsWord(n)}`);
  };

  const addToBoard = (target: { id: string; name: string }) => {
    if (disabled) return;
    // Boards hold pins you have; ISO pins in the selection are left out.
    addPinsToBoard(target.id, ids);
    const skipped = n - keptCount;
    toast.show({
      message: `Added ${pinsWord(keptCount)} to ${target.name}${skipped > 0 ? ` · ${skipped} ISO skipped` : ''}`,
    });
    onDone();
  };

  const requestRemove = () => { if (!disabled) setConfirm('remove'); };

  const dialogs = (
    <>
      {perCopy ? (
        <ConfirmDialog
          visible={confirm === 'iso'}
          title={`Add ${pinsWord(isoTargets().length)} to your ISO?`}
          message={`${onTradeCount() === 1 ? 'One is' : `${onTradeCount()} are`} For Trade and will come off For Trade. You keep all your copies. You can undo this.`}
          confirmLabel="Add to ISO"
          onConfirm={applyIsoKeepingCopies}
          onCancel={() => setConfirm(null)}
        />
      ) : (
        <ConfirmDialog
          visible={confirm === 'iso'}
          title={`Move ${pinsWord(n)} to your ISO?`}
          message={`You'll no longer own ${keptCount === 1 ? 'one of them' : `${keptCount} of them`}, and their copies and boards go with it. You can undo this.`}
          confirmLabel="Move to ISO"
          onConfirm={() => {
            const targets = changing('wanted');
            applyStatus('wanted', bulkStatusMessage('wanted', targets.length), targets);
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
      <Sheet
        visible={confirm === 'for_trade_copies'}
        onClose={() => setConfirm(null)}
        title={`Mark ${pinsWord(n)} For Trade`}
        footer={
          <View style={{ gap: spacing.sm }}>
            <Button label="All copies" onPress={applyAllCopies} />
            <Button label="One each" variant="secondary" onPress={applyOneEach} />
          </View>
        }
      >
        <Text style={{ color: colors.homeMuted, fontSize: 13, lineHeight: 18, fontFamily: 'Inter_500Medium' }}>
          Some of these pins have more than one copy. Trade all of them, or keep the rest and trade one of each?
        </Text>
      </Sheet>
      <ConfirmDialog
        visible={confirm === 'remove'}
        title={boardId ? `Remove ${pinsWord(n)} from this board?` : `Remove ${pinsWord(n)}?`}
        message={boardId
          ? 'They stay in your collection. You can undo this.'
          : 'They come off your collection and ISO. You can undo this.'}
        confirmLabel="Remove"
        destructive
        onConfirm={remove}
        onCancel={() => setConfirm(null)}
      />
    </>
  );

  return { n, disabled, keptCount, customBoards, chooseStatus, addToBoard, requestRemove, dialogs, destructiveTone: colors.destructive };
}

export function BulkSelectBar({ ids, onDone, boardId, bottomOffset, tabStatus }: BulkSelectBarProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const bulk = useBulkActions({ ids, onDone, boardId });
  const { n, disabled, keptCount, customBoards } = bulk;
  const [boardPicker, setBoardPicker] = useState(false);

  const addToBoard = (target: { id: string; name: string }) => {
    setBoardPicker(false);
    bulk.addToBoard(target);
  };

  const actions: { key: string; label: string; icon: keyof typeof Feather.glyphMap; onPress: () => void; tone?: string; hidden?: boolean }[] = [
    { key: 'owned', label: 'Owned', icon: 'check-circle', onPress: () => bulk.chooseStatus('owned') },
    { key: 'for_trade', label: 'For Trade', icon: 'repeat', onPress: () => bulk.chooseStatus('for_trade'), hidden: tabStatus === 'for_trade' },
    { key: 'wanted', label: 'ISO', icon: 'bookmark', onPress: () => bulk.chooseStatus('wanted'), hidden: tabStatus === 'wanted' },
    { key: 'board', label: 'Board', icon: 'folder-plus', onPress: () => !disabled && setBoardPicker(true), hidden: !!boardId || tabStatus === 'wanted' },
    { key: 'remove', label: 'Remove', icon: 'trash-2', onPress: bulk.requestRemove, tone: colors.destructive },
  ];

  return (
    <>
      <View
        style={[styles.bar, {
          backgroundColor: colors.homeSurface,
          borderColor: colors.homeLine,
          bottom: bottomOffset ?? 0,
          paddingBottom: bottomOffset ? spacing.sm : Math.max(insets.bottom, spacing.md),
        }]}
      >
        {actions.filter(a => !a.hidden).map(a => (
          <TouchableOpacity
            key={a.key}
            onPress={a.onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`${a.label}${a.key === 'remove' && boardId ? ' from board' : ''}, ${pinsWord(n)}`}
            accessibilityState={{ disabled }}
            style={[styles.action, { opacity: disabled ? 0.4 : 1 }]}
          >
            <Feather name={a.icon} size={18} color={a.tone ?? colors.homeInk} />
            <Text numberOfLines={1} style={[styles.actionLabel, { color: a.tone ?? colors.homeInk }]}>{a.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {bulk.dialogs}
      <Sheet visible={boardPicker} onClose={() => setBoardPicker(false)} title={`Add ${pinsWord(keptCount)} to a board`}>
        {customBoards.length === 0 ? (
          <Text style={[styles.hint, { color: colors.homeMuted }]}>No boards yet. Create one from the Boards row first.</Text>
        ) : customBoards.map(b => (
          <TouchableOpacity
            key={b.id}
            onPress={() => addToBoard(b)}
            accessibilityRole="button"
            style={[styles.boardRow, { borderBottomColor: colors.homeLine }]}
          >
            <Feather name="folder" size={16} color={colors.homeMuted} />
            <Text style={[styles.boardName, { color: colors.homeInk }]} numberOfLines={1}>{b.name}</Text>
            <Text style={[styles.hint, { color: colors.homeMuted }]}>{b.pinIds.length}</Text>
          </TouchableOpacity>
        ))}
        {n > keptCount && (
          <Text style={[styles.hint, { color: colors.homeMuted, marginTop: spacing.sm }]}>
            Boards hold pins you have, so the {n - keptCount} ISO {n - keptCount === 1 ? 'pin is' : 'pins are'} left out.
          </Text>
        )}
      </Sheet>
    </>
  );
}

/** Space the bulk bar takes, so grids can pad their last row clear of it. */
export const BULK_BAR_HEIGHT = 64;

/** Where a bar sits on a tab screen: just above the tab bar. */
export function tabBarOffset(insetBottom: number): number {
  return Platform.OS === 'web' ? WEB_TAB_BAR_HEIGHT : insetBottom + 52;
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute', left: 0, right: 0,
    flexDirection: 'row', justifyContent: 'space-around',
    paddingTop: spacing.sm, paddingHorizontal: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  action: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: radius.md },
  actionLabel: { fontSize: 11.5, fontFamily: 'Inter_600SemiBold' },
  boardRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 52, borderBottomWidth: StyleSheet.hairlineWidth },
  boardName: { flex: 1, fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  hint: { fontSize: 13, fontFamily: 'Inter_500Medium', lineHeight: 18 },
});
