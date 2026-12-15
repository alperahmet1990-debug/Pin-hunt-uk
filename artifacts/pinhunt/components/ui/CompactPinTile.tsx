/**
 * CompactPinTile — a catalogue pin as a PinTile (UX-043, #126). Kept so
 * existing call sites (set detail, Pin detail's set strip) don't change; new
 * code should use PinTile directly.
 */
import React from 'react';
import type { AccessibilityActionEvent, AccessibilityActionInfo } from 'react-native';
import type { CataloguePin } from '@workspace/pin-repository';
import type { CollectionStatus } from '@/types/pin';
import { PinTile } from './PinTile';

interface CompactPinTileProps {
  pin: CataloguePin;
  /** Caption in place of the pin's title (VoiceOver keeps the title), e.g. the variant on a set's page. */
  displayTitle?: string;
  titleLines?: 1 | 2;
  owned: boolean;
  size: number;
  onPress: () => void;
  /** Small "+" affordance for a missing pin. */
  onQuickAdd?: () => void;
  /**
   * Collection status for the corner marker (Owned ✓, For Trade ⇄, ISO bookmark).
   * Without it the tile only marks owned pins, as before.
   */
  status?: CollectionStatus;
  /** Copies owned; shown as ×N in the top-left corner when above 1. */
  copies?: number;
  /** For Trade copies when only some are (splitForTrade). */
  splitCopies?: number;
  /**
   * Select mode: true/false shows a selection circle and makes the tile a
   * checkbox (UX-022). Leave undefined outside select mode.
   */
  selected?: boolean;
  /** Long-press quick actions (UX-016). */
  onLongPress?: () => void;
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  /** "UK sold ~£12" under the name (#915). */
  soldLabel?: string;
}

export function CompactPinTile({ pin, displayTitle, titleLines, owned, size, onPress, onQuickAdd, status, copies, splitCopies, selected, onLongPress, accessibilityActions, onAccessibilityAction, soldLabel }: CompactPinTileProps) {
  return (
    <PinTile
      title={pin.title}
      displayTitle={displayTitle}
      titleLines={titleLines}
      imageUrl={pin.imageUrl}
      size={size}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      status={status && status !== 'none' ? status : owned ? 'owned' : undefined}
      copies={copies}
      splitCopies={splitCopies}
      missing={!owned}
      selected={selected}
      onQuickAdd={!owned ? onQuickAdd : undefined}
      soldLabel={soldLabel}
    />
  );
}
