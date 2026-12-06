/**
 * Admin home: the image pipeline at a glance (#931), App Creator only.
 *
 *   Seller nightly   last run, ok / some sellers failed / failed, new photos
 *   Waiting          photos waiting for review (seller, contributed, board)
 *   Pin & Pop        newest pin and when it arrived; "quiet" after 7 days
 *
 * Reads GET /api/admin/pipeline/summary; each row says so when its part
 * can't be read. Reloads every time Admin home is shown.
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { API_BASE } from '@/lib/apiBase';
import { radius, spacing } from '@/constants/theme';
import { timeAgo } from '@/utils/events';
import { localeFor, type HomeMarket } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { useNow } from '@/hooks/useNow';

export interface PipelineSummary {
  seller: { finishedAt: string; status: 'ok' | 'partial' | 'failed'; sellers: number; failedSellers: number; newPhotos: number | null } | null;
  waiting: { lanes: Array<{ key: string; label: string; count: number | null }>; total: number } | null;
  pinAndPop: { highestPinhuntId: string; addedAt: string; health: 'ok' | 'quiet' } | null;
}

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';
export interface PipelineLine { key: 'seller' | 'waiting' | 'pinAndPop'; title: string; text: string; detail?: string; tone: Tone }

const plural = (n: number, one: string, many = `${one}s`, market?: HomeMarket) => `${n.toLocaleString(localeFor(market))} ${n === 1 ? one : many}`;

/** The three rows, from the server summary (null: it couldn't be read at all). */
export function pipelineLines(data: PipelineSummary | null, now: number, market: HomeMarket = "UK"): PipelineLine[] {
  const num = (n: number, one: string) => plural(n, one, `${one}s`, market);
  const s = data?.seller ?? null;
  const seller: PipelineLine = !data
    ? { key: 'seller', title: 'Seller nightly', text: 'Couldn’t read it', tone: 'muted' }
    : !s
      ? { key: 'seller', title: 'Seller nightly', text: 'No run recorded yet', tone: 'muted' }
      : {
          key: 'seller',
          title: 'Seller nightly',
          text: `${s.status === 'ok' ? 'OK' : s.status === 'partial' ? `${num(s.failedSellers, "seller")} failed` : 'Failed'} · ${timeAgo(s.finishedAt, now)}`,
          detail: s.newPhotos === null ? undefined : `${num(s.newPhotos, "new photo")} stored`,
          tone: s.status === 'ok' ? 'ok' : s.status === 'partial' ? 'warn' : 'bad',
        };

  const w = data?.waiting ?? null;
  const counted = (w?.lanes ?? []).filter(l => l.count !== null);
  const waiting: PipelineLine = !w
    ? { key: 'waiting', title: 'Waiting for review', text: 'Couldn’t count them', tone: 'muted' }
    : {
        key: 'waiting',
        title: 'Waiting for review',
        text: w.total === 0 ? 'Nothing waiting' : num(w.total, "photo"),
        detail: counted.filter(l => (l.count ?? 0) > 0).map(l => `${l.label} ${l.count!.toLocaleString(localeFor(market))}`).join(' · ') || undefined,
        tone: w.total === 0 ? 'ok' : 'warn',
      };

  const p = data?.pinAndPop ?? null;
  const pinAndPop: PipelineLine = !data
    ? { key: 'pinAndPop', title: 'Pin & Pop sync', text: 'Couldn’t read it', tone: 'muted' }
    : !p
      ? { key: 'pinAndPop', title: 'Pin & Pop sync', text: 'No Pin & Pop pins on this server', tone: 'muted' }
      : {
          key: 'pinAndPop',
          title: 'Pin & Pop sync',
          text: p.health === 'ok' ? `Newest pin ${timeAgo(p.addedAt, now)}` : `Quiet: no new pin for ${timeAgo(p.addedAt, now).replace(' ago', '')}`,
          detail: p.highestPinhuntId,
          tone: p.health === 'ok' ? 'ok' : 'warn',
        };

  return [seller, waiting, pinAndPop];
}

const ICON: Record<PipelineLine['key'], React.ComponentProps<typeof Feather>['name']> = {
  seller: 'moon',
  waiting: 'inbox',
  pinAndPop: 'refresh-cw',
};

export function PipelineCard({ token }: { token?: string }) {
  const colors = useColors();
  const now = useNow();
  const market = useFormatMarket();
  const [data, setData] = useState<PipelineSummary | null | undefined>(undefined);

  const load = useCallback(async () => {
    if (!token) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(`${API_BASE}/admin/pipeline/summary`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
      setData(r.ok ? ((await r.json()) as PipelineSummary) : null);
    } catch {
      setData(null);
    } finally {
      clearTimeout(timer);
    }
  }, [token]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const toneColor: Record<Tone, string> = { ok: colors.owned, warn: colors.homeSandInk, bad: colors.destructive, muted: colors.homeMuted };

  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.homeMuted }]} accessibilityRole="header">IMAGE PIPELINE</Text>
      <View testID="pipeline-card" style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        {data === undefined ? (
          <View style={styles.center}><ActivityIndicator color={colors.homeCoral} /></View>
        ) : pipelineLines(data, now, market).map((line, i) => (
          <View
            key={line.key}
            testID={`pipeline-${line.key}`}
            accessible
            accessibilityLabel={[line.title, line.text, line.detail].filter(Boolean).join(', ')}
            style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.homeLine }]}
          >
            <View style={[styles.icon, { backgroundColor: colors.homeAqua }]}>
              <Feather name={ICON[line.key]} size={15} color={colors.homeCoralDeep} />
            </View>
            <View style={styles.text}>
              <Text style={[styles.title, { color: colors.homeInk }]}>{line.title}</Text>
              <View style={styles.status}>
                <View style={[styles.dot, { backgroundColor: toneColor[line.tone] }]} />
                <Text style={[styles.statusText, { color: line.tone === 'muted' ? colors.homeMuted : colors.homeInk }]}>{line.text}</Text>
              </View>
              {line.detail ? <Text style={[styles.detail, { color: colors.homeMuted }]} numberOfLines={2}>{line.detail}</Text> : null}
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  sectionTitle: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.8 },
  card: { borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: spacing.md },
  center: { paddingVertical: spacing.lg, alignItems: 'center' },
  row: { flexDirection: "row", alignItems: "flex-start", gap: spacing.md, paddingVertical: 12 },
  icon: { width: 32, height: 32, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  detail: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 16 },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 13, fontFamily: "Inter_500Medium", flexShrink: 1 },
});
