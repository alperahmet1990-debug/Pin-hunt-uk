/**
 * What AuthGuard shows before it can route (#892): a quiet loading screen
 * while the session and profile are checked, then, if PinHunt can't be
 * reached in time, a plain message with Try again. Never an empty screen.
 */
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useColors } from '@/hooks/useColors';
import { ErrorState } from '@/components/ui/ErrorState';
import type { UserError } from '@/utils/userError';

/** A normal start-up finishes well within this, so no spinner flashes. */
export const SPINNER_DELAY_MS = 600;

export const STARTUP_UNREACHABLE: UserError = {
  kind: 'unreachable',
  title: "Can't reach PinHunt",
  message: 'Check your connection, then try again. If it keeps happening, PinHunt may be busy for a few minutes.',
};

export function StartupLoading() {
  const colors = useColors();
  const [showSpinner, setShowSpinner] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShowSpinner(true), SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View testID="startup-loading" style={[styles.screen, { backgroundColor: colors.homeBackground }]}>
      {showSpinner && (
        <ActivityIndicator testID="startup-spinner" accessibilityLabel="Loading PinHunt" color={colors.homeMuted} />
      )}
    </View>
  );
}

export function StartupUnreachable({ onRetry }: { onRetry: () => void }) {
  const colors = useColors();
  return (
    <View testID="startup-unreachable" style={[styles.screen, { backgroundColor: colors.homeBackground }]}>
      <ErrorState error={STARTUP_UNREACHABLE} onRetry={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
