/**
 * Admin home: the image pipeline at a glance (#931), App Creator only.
 *
 *   Seller nightly    ok / failed / quiet, from the newest seller photo and
 *                     how many arrived or failed in the last 24 h
 *   Matches waiting   seller photos waiting in the seller match lane; tap to
 *                     review them
 *   Pin & Pop sync    pins from Pin & Pop and when the newest arrived, or
 *                     that it isn't set up on this server
 *
 * Reads GET /api/admin/pipeline/status (#968). A row whose part couldn't be
 * read says so; the others still show. Reloads each time Admin home is shown.
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { API_BASE } from '@/lib/apiBase';
import { radius, spacing } from '@/constants/theme';
import { timeAgo } from '@/utils/events';
import { localeFor, type HomeMarket } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { useNow } from '@/hooks/useNow';

/** The server's answer (artifacts/api-server/src/routes/admin-pipeline-status.ts). */
export interface PipelineStatus {
  sellerNightly: { state: 'ok' | 'failed' | 'quiet' | 'never'; lastPhotoAt: string | null; newPhotos24h: number; failedPhotos24h: number } | null;
  matchesWaiting: number | null;
  pinAndPop: { state: 'ok' | 'attention' | 'not_configured'; pins: number; lastAddedAt: string | null; tokenConfigured: boolean } | null;
}

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';
export interface PipelineLine {
  key: 'seller' | 'matches' | 'pinAndPop';
  title: string;
  text: string;
  detail?: string;
  tone: Tone;
  href?: Href;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isTime = (v: unknown): v is string | null => v === null || (typeof v === 'string' && !Number.isNaN(Date.parse(v)));

/**
 * Checks the server's answer part by part. A part that isn't the expected
 * shape becomes null ("Couldn't read it") rather than breaking Admin home.
 */
export function readPipelineStatus(raw: unknown): PipelineStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const s = r.sellerNightly as Record<string, unknown> | null | undefined;
  const p = r.pinAndPop as Record<string, unknown> | null | undefined;
  return {
    sellerNightly: s && typeof s === 'object' && ['ok', 'failed', 'quiet', 'never'].includes(s.state as string)
      && isTime(s.lastPhotoAt) && isNum(s.newPhotos24h) && isNum(s.failedPhotos24h)
      ? { state: s.state as 'ok' | 'failed' | 'quiet' | 'never', lastPhotoAt: s.lastPhotoAt, newPhotos24h: s.newPhotos24h, failedPhotos24h: s.failedPhotos24h }
      : null,
    matchesWaiting: isNum(r.matchesWaiting) ? r.matchesWaiting : null,
    pinAndPop: p && typeof p === 'object' && ['ok', 'attention', 'not_configured'].includes(p.state as string)
      && isNum(p.pins) && isTime(p.lastAddedAt) && typeof p.tokenConfigured === 'boolean'
      ? { state: p.state as 'ok' | 'attention' | 'not_configured', pins: p.pins, lastAddedAt: p.lastAddedAt, tokenConfigured: p.tokenConfigured }
      : null,
  };
}

const SELLER_MATCHES: Href = { pathname: '/admin/review-run', params: { lane: 'seller_matches' } } as Href;

/** The three rows. `data` null: the status couldn't be read at all. */
export function pipelineLines(data: PipelineStatus | null, now: number, market: HomeMarket = 'UK'): PipelineLine[] {
  const num = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString(localeFor(market))} ${n === 1 ? one : many}`;
  const ago = (iso: string) => timeAgo(iso, now);
  const unread = 'Couldn’t read it';

  const s = data?.sellerNightly ?? null;
  const lastDay = s ? [
    `${num(s.newPhotos24h, 'new photo')} in the last day`,
    s.failedPhotos24h > 0 ? `${s.failedPhotos24h.toLocaleString(localeFor(market))} failed` : null,
  ].filter(Boolean).join(' · ') : undefined;
  const seller: PipelineLine = !s
    ? { key: 'seller', title: 'Seller nightly', text: unread, tone: 'muted' }
    : s.state === 'failed'
      // A failure always says when the last photo arrived, or that none ever has.
      ? { key: 'seller', title: 'Seller nightly', text: `Failed: no new photos stored · ${s.lastPhotoAt ? `newest photo ${ago(s.lastPhotoAt)}` : 'no photo stored yet'}`, detail: lastDay, tone: 'bad' }
      : s.state === 'never' || !s.lastPhotoAt
        ? { key: 'seller', title: 'Seller nightly', text: 'No seller photos yet', tone: 'muted' }
        : s.state === 'quiet'
          ? { key: 'seller', title: 'Seller nightly', text: `Quiet: newest photo ${ago(s.lastPhotoAt)}`, detail: lastDay, tone: 'warn' }
          : { key: 'seller', title: 'Seller nightly', text: `OK · newest photo ${ago(s.lastPhotoAt)}`, detail: lastDay, tone: s.failedPhotos24h > 0 ? 'warn' : 'ok' };

  const m = data?.matchesWaiting ?? null;
  const matches: PipelineLine = m === null
    ? { key: 'matches', title: 'Matches waiting', text: 'Couldn’t count them', tone: 'muted' }
    : m === 0
      ? { key: 'matches', title: 'Matches waiting', text: 'Nothing waiting', tone: 'ok' }
      : { key: 'matches', title: 'Matches waiting', text: `${num(m, 'seller photo')} to review`, tone: 'warn', href: SELLER_MATCHES };

  const p = data?.pinAndPop ?? null;
  const pinAndPop: PipelineLine = !p
    ? { key: 'pinAndPop', title: 'Pin & Pop sync', text: unread, tone: 'muted' }
    : p.state === 'not_configured'
      ? { key: 'pinAndPop', title: 'Pin & Pop sync', text: 'Not set up on this server', tone: 'muted' }
      : p.state === 'attention'
        ? { key: 'pinAndPop', title: 'Pin & Pop sync', text: 'Set up, but no Pin & Pop pins yet', tone: 'bad' }
        : {
            key: 'pinAndPop',
            title: 'Pin & Pop sync',
            text: num(p.pins, 'pin'),
            detail: p.lastAddedAt ? `Newest added ${ago(p.lastAddedAt)}` : undefined,
            tone: 'ok',
          };

  return [seller, matches, pinAndPop];
}

const ICON: Record<PipelineLine['key'], React.ComponentProps<typeof Feather>['name']> = {
  seller: 'moon',
  matches: 'inbox',
  pinAndPop: 'refresh-cw',
};

export function PipelineCard({ token }: { token?: string }) {
  const colors = useColors();
  const router = useRouter();
  const now = useNow();
  const market = useFormatMarket();
  const [data, setData] = useState<PipelineStatus | null | undefined>(undefined);

  // Each focus starts one request; leaving the screen (or focusing again)
  // aborts it, and an aborted request never sets the card.
  useFocusEffect(useCallback(() => {
    if (!token) return undefined;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let active = true;
    (async () => {
      try {
        const r = await fetch(`${API_BASE}/admin/pipeline/status`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
        const next = r.ok ? readPipelineStatus(await r.json()) : null;
        if (active) setData(next);
      } catch {
        if (active) setData(null);
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [token]));

  const toneColor: Record<Tone, string> = { ok: colors.owned, warn: colors.homeSandInk, bad: colors.destructive, muted: colors.homeMuted };

  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.homeMuted }]} accessibilityRole="header">IMAGE PIPELINE</Text>
      <View testID="pipeline-card" style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        {data === undefined ? (
          <View style={styles.center}><ActivityIndicator color={colors.homeCoral} accessibilityLabel="Loading the image pipeline" /></View>
        ) : pipelineLines(data, now, market).map((line, i) => {
          const body = (
            <>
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
              {line.href ? <Feather name="chevron-right" size={18} color={colors.homeMuted} style={styles.chevron} /> : null}
            </>
          );
          const rowStyle = [styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.homeLine }];
          const label = [line.title, line.text, line.detail].filter(Boolean).join(', ');
          return line.href ? (
            <TouchableOpacity
              key={line.key}
              testID={`pipeline-${line.key}`}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityHint="Opens the seller photos to review"
              onPress={() => router.push(line.href!)}
              activeOpacity={0.85}
              style={rowStyle}
            >
              {body}
            </TouchableOpacity>
          ) : (
            <View key={line.key} testID={`pipeline-${line.key}`} accessible accessibilityLabel={label} style={rowStyle}>
              {body}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  sectionTitle: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.8 },
  card: { borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: spacing.md },
  center: { paddingVertical: spacing.lg, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingVertical: 12, minHeight: 44 },
  icon: { width: 32, height: 32, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  detail: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 16 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 13, fontFamily: 'Inter_500Medium', flexShrink: 1 },
  chevron: { alignSelf: 'center' },
});
