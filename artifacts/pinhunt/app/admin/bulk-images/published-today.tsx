/**
 * Admin Bulk Image Matcher — Published today (App Creator only, read only).
 *
 * Every pin photo that went live today (UK time), whatever route it came
 * through: the bulk image matcher, board scans, and admin or contributor
 * photos approved into the catalogue. Counts per route at the top, then each
 * photo with its pin, who published it and when. Tap a pin to open it.
 *
 * API: routes/bulk-images.ts (GET /published-today).
 * Rules: services/bulkImages/publishedToday.ts.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter, type Href } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { localeFor } from '@/utils/format';
import { Btn } from './published';

export const SOURCES = ['matcher', 'board_scan', 'admin', 'contributor', 'other'] as const;
export type Source = (typeof SOURCES)[number];

export const SOURCE_LABEL: Record<Source, string> = {
  matcher: 'Bulk matcher',
  board_scan: 'Board scan',
  admin: 'Admin photo',
  contributor: 'Contributor photo',
  other: 'Other',
};

export interface PublishedPhoto {
  key: string; source: Source; sourceId: string | null; publishedAt: string; thumbUrl: string | null;
  pinhuntId: string | null; pinTitle: string | null; publishedBy: string | null; batchId: string | null;
}
export interface PublishedToday {
  date: string; since: string; counts: Record<Source, number>; total: number; truncated: boolean; photos: PublishedPhoto[];
}

/** A time of day in UK time, e.g. "14:05". */
export function ukTime(iso: string): string {
  return new Intl.DateTimeFormat(localeFor('UK'), { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** "Wednesday 9 December" for the day's YYYY-MM-DD. */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(localeFor('UK'), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(y, m - 1, d)));
}

export default function PublishedTodayScreen() {
  const colors = useColors();
  const router = useRouter();
  const { session } = useAuth();
  const token = session?.access_token;
  const [data, setData] = useState<PublishedToday | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/admin/bulk-images/published-today`, { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => ({}));
      if (res.status === 404) throw new Error('The bulk image matcher is not switched on for this server.');
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      if (id === reqId.current) setData(body as PublishedToday);
    } catch (e) {
      if (id === reqId.current) setError(e instanceof Error ? e.message : 'Could not load today\'s photos.');
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const shown = data ? data.photos.filter((p) => !source || p.source === source) : [];

  const chip = (key: string, label: string, on: boolean, onPress: () => void) => (
    <Pressable key={key} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
      <Text style={[styles.meta, { color: colors.homeInk, fontFamily: on ? 'Inter_600SemiBold' : 'Inter_400Regular' }]}>{label}</Text>
    </Pressable>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Published today' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <Text style={[styles.lead, { color: colors.homeMuted }]}>
          Every pin photo that went live today (UK time), from the bulk matcher, board scans, and admin or contributor photos. Read only.
        </Text>

        {data && (
          <View testID="published-today-counts" style={styles.counts}>
            <View style={[styles.countBox, { backgroundColor: colors.homeSurface, borderColor: colors.homeCoral }]}>
              <Text style={[styles.countNum, { color: colors.homeInk }]}>{data.total.toLocaleString()}</Text>
              <Text style={[styles.small, { color: colors.homeMuted }]}>{dayLabel(data.date)}</Text>
            </View>
            {SOURCES.filter((s) => s !== 'other' || data.counts.other > 0).map((s) => (
              <View key={s} style={[styles.countBox, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <Text style={[styles.countNum, { color: data.counts[s] ? colors.homeInk : colors.homeMuted }]}>{data.counts[s].toLocaleString()}</Text>
                <Text style={[styles.small, { color: colors.homeMuted }]}>{SOURCE_LABEL[s]}</Text>
              </View>
            ))}
          </View>
        )}

        {data && data.total > 0 && (
          <View style={styles.row}>
            {chip('all', 'All', source === null, () => setSource(null))}
            {SOURCES.filter((s) => data.counts[s] > 0).map((s) => chip(s, SOURCE_LABEL[s], source === s, () => setSource(s)))}
            <Btn icon="refresh-cw" label="Refresh" onPress={load} disabled={loading} />
          </View>
        )}

        {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
        {data?.truncated && (
          <Text style={[styles.meta, { color: colors.homeMuted }]}>A busy day: the list shows the newest 500 matcher photos and the newest 500 others. The counts cover the whole day.</Text>
        )}
        {data && data.total === 0 && !loading && (
          <Text style={[styles.meta, { color: colors.homeMuted }]}>Nothing published yet today.</Text>
        )}

        <View style={styles.list}>
          {shown.map((p) => (
            <PhotoRow key={p.key} photo={p} onOpenPin={(id) => router.push({ pathname: '/pin/[id]', params: { id } })}
              onOpenBatch={(batchId) => router.push(`/admin/bulk-images/${batchId}` as Href)} />
          ))}
        </View>

        {loading && <ActivityIndicator color={colors.homeCoral} />}
      </ScrollView>
    </>
  );
}

function PhotoRow({ photo: p, onOpenPin, onOpenBatch }: {
  photo: PublishedPhoto; onOpenPin: (pinhuntId: string) => void; onOpenBatch: (batchId: string) => void;
}) {
  const colors = useColors();
  const sourceLabel = p.source === 'other' && p.sourceId ? `Other (${p.sourceId})` : SOURCE_LABEL[p.source];
  return (
    <View style={[styles.item, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={[styles.img, { backgroundColor: colors.homeAqua }]}>
        {p.thumbUrl ? <Image source={{ uri: p.thumbUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" accessibilityLabel={`Photo of ${p.pinTitle ?? p.pinhuntId ?? 'pin'}`} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        {p.pinhuntId ? (
          <Pressable onPress={() => onOpenPin(p.pinhuntId!)} accessibilityRole="link" hitSlop={4}>
            <Text style={[styles.title, { color: colors.homeInk }]} numberOfLines={2}>{p.pinTitle ?? p.pinhuntId}</Text>
          </Pressable>
        ) : (
          <Text style={[styles.title, { color: colors.homeMuted }]}>Pin not found</Text>
        )}
        {p.pinhuntId ? <Text style={[styles.small, { color: colors.homeMuted }]}>{p.pinhuntId}</Text> : null}
        <Text style={[styles.small, { color: colors.homeInk }]}>
          {sourceLabel} · {ukTime(p.publishedAt)}{p.publishedBy ? ` · by ${p.publishedBy}` : ''}
        </Text>
        <View style={styles.row}>
          {p.pinhuntId ? (
            <Pressable onPress={() => onOpenPin(p.pinhuntId!)} accessibilityRole="link" hitSlop={6}>
              <Text style={[styles.small, { color: colors.homeCoral, textDecorationLine: 'underline' }]}>Open pin</Text>
            </Pressable>
          ) : null}
          {p.batchId ? (
            <Pressable onPress={() => onOpenBatch(p.batchId!)} accessibilityRole="link" hitSlop={6}>
              <Text style={[styles.small, { color: colors.homeCoral, textDecorationLine: 'underline' }]}>Open batch</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 48, maxWidth: 900, width: '100%', alignSelf: 'center' },
  lead: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  small: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 16 },
  title: { fontSize: 14, fontFamily: 'Inter_600SemiBold', lineHeight: 19 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  countBox: { minWidth: 96, flexGrow: 1, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  countNum: { fontSize: 22, fontFamily: 'Inter_700Bold' },
  list: { gap: 8 },
  item: { flexDirection: 'row', gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 8 },
  img: { width: 72, height: 72, borderRadius: radius.sm, overflow: 'hidden' },
});
