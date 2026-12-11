/**
 * Admin → Small Photo Copies (#40). App Creator only (the API refuses anyone else).
 *
 * New catalogue photos get 256 and 512 px copies when they're published, and
 * lists load those instead of the full photo. Photos published before that
 * have none (the app shows the full photo for them). "Make copies" makes the
 * missing ones on the server, in the background: it adds files only, never
 * changes a photo or a pin, and skips photos that already have copies, so it
 * is safe to run again.
 *
 * API: routes/admin.ts (GET /admin/catalogue-thumbs, POST /admin/catalogue-thumbs/run).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { Btn } from '@/components/admin/live/shared';

export interface CopiesStatus {
  running: boolean;
  total: number | null;
  checked: number;
  made: number;
  skipped: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

const POLL_MS = 3000;

/** One line on the run: progress while it runs, the outcome after. */
export function copiesSummary(s: CopiesStatus): string | null {
  if (s.running) {
    const of = s.total !== null ? ` of ${s.total.toLocaleString()}` : '';
    return `Working: ${s.checked.toLocaleString()}${of} checked, ${s.made.toLocaleString()} made.`;
  }
  if (!s.finishedAt) return null;
  const parts = [`${s.made.toLocaleString()} made`, `${s.skipped.toLocaleString()} already had them`];
  if (s.failed) parts.push(`${s.failed.toLocaleString()} couldn't be read`);
  return s.error ? `Stopped early: ${s.error}` : `Done: ${parts.join(', ')}.`;
}

export default function PhotoCopiesScreen() {
  const colors = useColors();
  const { session } = useAuth();
  const token = session?.access_token;
  const [photos, setPhotos] = useState<number | null>(null);
  const [status, setStatus] = useState<CopiesStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const call = useCallback(async (method: 'GET' | 'POST', path: string) => {
    const res = await fetch(`${API_BASE}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    return body;
  }, [token]);

  const refresh = useCallback(async () => {
    try {
      const body = await call('GET', '/admin/catalogue-thumbs');
      setPhotos(typeof body.photos === 'number' ? body.photos : null);
      setStatus(body.status ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load.');
    }
  }, [call]);

  useEffect(() => { if (token) refresh(); }, [token, refresh]);

  // While a run goes, check on it every few seconds.
  useEffect(() => {
    if (!status?.running) return;
    const t = setTimeout(refresh, POLL_MS);
    return () => clearTimeout(t);
  }, [status, refresh]);

  const start = async () => {
    setStarting(true);
    try {
      const body = await call('POST', '/admin/catalogue-thumbs/run');
      setStatus(body.status ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start.');
    } finally {
      setStarting(false);
    }
  };

  const summary = status ? copiesSummary(status) : null;

  return (
    <>
      <Stack.Screen options={{ title: 'Small Photo Copies' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <Text style={[styles.body, { color: colors.homeInk }]}>
            Lists and grids load a small copy of each catalogue photo instead of the full one, so they open faster and use less data.
            New photos get their copies when they're published.
          </Text>
          <Text style={[styles.body, { color: colors.homeMuted }]}>
            Make copies for photos published before this. It adds files only, never changes a photo or a pin, and skips photos that already have copies.
          </Text>
          {photos !== null && (
            <Text testID="photo-copies-count" style={[styles.body, { color: colors.homeInk }]}>
              {photos.toLocaleString()} pins have a catalogue photo.
            </Text>
          )}
          {summary && <Text testID="photo-copies-status" style={[styles.body, { color: colors.homeInk }]}>{summary}</Text>}
          {error && <Text style={[styles.body, { color: colors.destructive }]}>{error}</Text>}
          <Btn
            testID="photo-copies-run"
            kind="primary"
            icon="copy"
            label={status?.running ? 'Making copies…' : 'Make copies'}
            disabled={!token || starting || !!status?.running}
            onPress={start}
          />
        </View>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 48, maxWidth: 700, width: '100%', alignSelf: 'center' },
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 10 },
  body: { fontSize: 15, fontFamily: 'Inter_400Regular', lineHeight: 21 },
});
