/**
 * The collection's value totals on My Collection (valuation UI): feeds
 * CollectionValueSummary from the held pins and their per-copy counts.
 */
import React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { View } from 'react-native';
import { CollectionValueSummary } from '@/components/CollectionValueSummary';
import { useCollectionValues, type CollectionPin } from '@/hooks/useCollectionValues';

export function CollectionValueCard({ pins, style }: { pins: readonly CollectionPin[]; style?: StyleProp<ViewStyle> }) {
  const { currency, valued } = useCollectionValues(pins);
  if (pins.length === 0) return null;
  return (
    <View style={style}>
      <CollectionValueSummary pins={valued} homeCurrency={currency} title="Collection value" />
    </View>
  );
}
