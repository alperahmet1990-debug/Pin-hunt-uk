/**
 * Live photos → On pin pages → Today (was the "Published today" screen).
 * App Creator only, read only.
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
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { localeFor } from '@/utils/format';
import { Btn, FilterChip, LiveRow, liveStyles } from './shared';

export const SOURCES = ['matcher', 'board_scan', 'admin', 'contributor', 'other'] as const;
export type Source = (typeof SOURCES)[number];

export const SOURCE_LABEL: Record<Source, string> = {
  matcher: 'Bulk matcher',
  board_scan: 'Board scan',
  admin: 'Admin photo',
  contributor: 'Contributor photo',
  other: 'Other',
};

export interface TodayPhoto {
  key: string; source: Source; sourceId: string | null; publishedAt: string; thumbUrl: string | null;
  pinhuntId: string | null; pinTitle: string | null; publishedBy: string | null; batchId: string | null;
}
export interface PublishedToday {
  date: string; since: string; counts: Record<Source, number>; total: number; truncated: boolean; photos: TodayPhoto[];
}

/** A time of day in UK time, e.g. "14:05". */
export function ukTime(iso: string): string {
  return new Intl.DateTimeFormat(localeFor('UK'), { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** "Tuesday 9 December" for the day's YYYY-MM-DD. */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(localeFor('UK'), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Loads GET /published-today (shared by this panel and the matcher home's Today tile). */
export async function fetchPublishedToday(token: string | undefined): Promise<PublishedToday> {
  const res = await fetch(`${API_BASE}/admin/bulk-images/published-today`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 404) throw new Error('The bulk image matcher is not switched on for this server.');
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as PublishedToday;
}

export function PublishedTodayPanel() {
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
      const body = await fetchPublishedToday(token);
      if (id === reqId.current) setData(body);
    } catch (e) {
      if (id === reqId.current) setError(e instanceof Error ? e.message : 'Could not load today\'s photos.');
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const shown = data ? data.photos.filter((p) => !source || p.source === source) : [];

  return (
    <View style={{ gap: 12 }}>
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
        <View style={liveStyles.wrap}>
          <FilterChip label="All" on={source === null} onPress={() => setSource(null)} accessibilityLabel="All routes" />
          {SOURCES.filter((s) => data.counts[s] > 0).map((s) => (
            <FilterChip key={s} label={SOURCE_LABEL[s]} on={source === s} onPress={() => setSource(s)} />
          ))}
          <Btn icon="refresh-cw" label="Refresh" onPress={load} disabled={loading} />
        </View>
      )}

      {error && <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text>}
      {data?.truncated && (
        <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>A busy day: the list shows the newest 500 matcher photos and the newest 500 others. The counts cover the whole day.</Text>
      )}
      {data && data.total === 0 && !loading && (
        <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>Nothing published yet today.</Text>
      )}

      {shown.map((p) => {
        const openPin = p.pinhuntId ? () => router.push({ pathname: '/pin/[id]', params: { id: p.pinhuntId! } }) : undefined;
        const sourceLabel = p.source === 'other' && p.sourceId ? `Other (${p.sourceId})` : SOURCE_LABEL[p.source];
        return (
          <LiveRow key={p.key} testID={`today-${p.key}`}
            thumbs={[{ uri: p.thumbUrl, label: `Photo of ${p.pinTitle ?? p.pinhuntId ?? 'pin'}` }]}
            title={p.pinhuntId ? (p.pinTitle ?? p.pinhuntId) : 'Pin not found'}
            onOpen={openPin}
            meta={`${sourceLabel} · ${ukTime(p.publishedAt)}${p.publishedBy ? ` · by ${p.publishedBy}` : ''}`}
            detail={p.pinhuntId ? <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{p.pinhuntId}</Text> : null}
            primary={openPin ? { label: 'Open', icon: 'external-link', onPress: openPin, kind: 'secondary' } : null}
            more={p.batchId ? [{ label: 'Open batch', icon: 'layers', onPress: () => router.push(`/admin/bulk-images/${p.batchId}` as Href) }] : []} />
        );
      })}

      {loading && <ActivityIndicator color={colors.homeCoral} />}
    </View>
  );
}

const styles = StyleSheet.create({
  small: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 16 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  countBox: { minWidth: 96, flexGrow: 1, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  countNum: { fontSize: 22, fontFamily: 'Inter_700Bold' },
});
