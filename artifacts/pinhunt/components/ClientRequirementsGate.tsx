/**
 * Update-required gate (#1099). Sits outside AuthGuard so it also works when
 * signed out. It asks the server for the minimum API level at launch and each
 * time the app comes back to the foreground. Below the minimum it replaces the
 * app with "Update required": it first tries an over-the-air update, then the
 * store link.
 *
 * It never gates on doubt: no Supabase, a network error, a missing function
 * (migration 118 not applied) or an odd reply all leave the app usable, and
 * the app renders straight away instead of waiting for the check.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import * as Updates from 'expo-updates';
import { Feather } from '@expo/vector-icons';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { demoMinApiLevel } from '@/lib/demoMode';
import { CLIENT_API_LEVEL } from '@/constants/clientApi';
import { useColors } from '@/hooks/useColors';
import { Button } from '@/components/ui/Button';
import { spacing } from '@/constants/theme';
import {
  DEFAULT_UPDATE_MESSAGE,
  noUpdateMessage,
  needsUpdate,
  parseRequirements,
  type ClientRequirements,
} from '@/utils/clientRequirements';

export async function fetchClientRequirements(): Promise<ClientRequirements | null> {
  const demo = demoMinApiLevel();
  if (demo !== null) return { minApiLevel: demo, message: null, storeUrl: null };
  if (!isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.rpc('get_client_requirements' as never, { p_platform: Platform.OS } as never);
    if (error) return null;
    return parseRequirements(data);
  } catch {
    return null;
  }
}

export function ClientRequirementsGate({ children }: { children: React.ReactNode }) {
  const [required, setRequired] = useState<ClientRequirements | null>(null);
  const inFlight = useRef(false);

  const check = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const req = await fetchClientRequirements();
      // A failed check keeps the last answer: it never gates, and it never
      // lifts a gate that the server set.
      if (req) setRequired(needsUpdate(CLIENT_API_LEVEL, req) ? req : null);
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    check();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => sub.remove();
  }, [check]);

  if (required) return <UpdateRequired requirements={required} />;
  return <>{children}</>;
}

type UpdateStep = 'idle' | 'working' | 'none';

export function UpdateRequired({ requirements }: { requirements: ClientRequirements }) {
  const colors = useColors();
  const [step, setStep] = useState<UpdateStep>('idle');

  const update = useCallback(async () => {
    setStep('working');
    // Web has no over-the-air update: a reload fetches the current build.
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
      window.location.reload();
      return;
    }
    try {
      if (Updates.isEnabled) {
        const res = await Updates.checkForUpdateAsync();
        if (res.isAvailable) {
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
          return;
        }
      }
    } catch {
      // Fall through to the store link.
    }
    if (requirements.storeUrl) {
      try {
        await Linking.openURL(requirements.storeUrl);
        setStep('idle');
        return;
      } catch {
        // Fall through.
      }
    }
    setStep('none');
  }, [requirements.storeUrl]);

  return (
    <View testID="update-required" style={[styles.screen, { backgroundColor: colors.homeBackground }]}>
      <View style={[styles.icon, { backgroundColor: colors.homeAqua }]}>
        <Feather name="download" size={24} color={colors.homeInk} />
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>
        Update required
      </Text>
      <Text style={[styles.body, { color: colors.homeMuted }]}>{requirements.message ?? DEFAULT_UPDATE_MESSAGE}</Text>
      {step === 'none' && (
        <Text testID="update-none" accessibilityLiveRegion="polite" style={[styles.body, { color: colors.homeMuted }]}>
          {noUpdateMessage(Platform.OS)}
        </Text>
      )}
      <Button
        testID="update-now"
        label={step === 'none' ? 'Try again' : Platform.OS === 'web' ? 'Reload PinHunt' : 'Update now'}
        icon="refresh-cw"
        loading={step === 'working'}
        onPress={update}
        style={styles.button}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  icon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.lg },
  title: { fontFamily: 'Inter_700Bold', fontSize: 22, marginBottom: spacing.sm, textAlign: 'center' },
  body: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22, textAlign: 'center', marginBottom: spacing.md, maxWidth: 360 },
  button: { marginTop: spacing.md, alignSelf: 'stretch', maxWidth: 360 },
});
