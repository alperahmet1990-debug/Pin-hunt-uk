/**
 * Admin Bulk Image Matcher — home (App Creator only, staging first).
 *
 * In order (#1056):
 *   Needs you     photos to check and problems across every open batch, and
 *                 "Start checking" to the batch with the most. Hidden when
 *                 nothing needs you.
 *   + New batch   opens the new-batch form. A batch records where its photos
 *                 came from and what the supplier allowed before anything can
 *                 be uploaded; photos from a batch without public display
 *                 permission can be matched but never published.
 *   Your batches  each with a progress bar (done / working / needs you /
 *                 problems) and its own "N need you", then one legend.
 *   Live photos   one card into app/admin/bulk-images/live.tsx, with Today,
 *                 To check and Published (matcher photos live on pin pages).
 *
 * The numbers come from GET /batches, /published-today, /review/summary and
 * the `total` on the first page of GET /published?filter=all (left off the
 * tile when the server doesn't send it); see utils/bulkMatcherHome.ts.
 * API: artifacts/api-server/src/routes/bulk-images.ts.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { Stack, useRouter, type Href } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { Button, Chip } from '@/components/ui';
import { fetchPublishedToday } from '@/components/admin/live/PublishedTodayPanel';
import { fetchPublishedTotal } from '@/components/admin/live/PublishedPhotosPanel';
import { batchProgress, needsYou, plural, type BatchSummary } from '@/utils/bulkMatcherHome';

interface Batch {
  id: string;
  title: string;
  supplier_name: string;
  permission_public_display: boolean;
  created_at: string;
  summary: BatchSummary;
}

const BASES = [
  { key: 'own_photos', label: 'Our own photos' },
  { key: 'written_permission', label: 'Written permission' },
  { key: 'licence', label: 'Licence' },
  { key: 'other', label: 'Other' },
] as const;

const LIVE = '/admin/bulk-images/live';

export default function BulkImageBatchesScreen() {
  const market = useFormatMarket();
  const colors = useColors();
  const router = useRouter();
  const { session } = useAuth();
  const token = session?.access_token;

  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    title: '', supplierName: '', permissionBasis: 'own_photos', licence: '', permissionNotes: '', sets: '',
    permissionPublicDisplay: false,
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [today, setToday] = useState<number | null>(null);
  const [toCheck, setToCheck] = useState<number | null>(null);
  const [published, setPublished] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/admin/bulk-images/batches`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (res.status === 404) throw new Error('The bulk image matcher is not switched on for this server (staging only).');
      if (!res.ok) throw new Error(data.error ?? 'Could not load batches.');
      setBatches(data.batches);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load batches.');
    } finally {
      setLoading(false);
    }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  // The Live photos tiles. A count that can't be loaded is left off the tile.
  useEffect(() => {
    if (!token) return;
    let live = true;
    fetchPublishedToday(token).then((d) => { if (live) setToday(d.total); }).catch(() => {});
    fetchPublishedTotal(token).then((n) => { if (live) setPublished(n); }).catch(() => {});
    fetch(`${API_BASE}/admin/bulk-images/review/summary`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok) return;
        const s = await res.json();
        if (live && s?.photos && s?.pins) setToCheck((s.photos.to_review ?? 0) + (s.pins.to_review ?? 0));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [token]);

  const ny = useMemo(() => needsYou(batches), [batches]);

  const create = async () => {
    if (!token) return;
    setSaving(true);
    setFormError(null);
    try {
      const res = await fetch(`${API_BASE}/admin/bulk-images/batches`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? 'Could not create the batch.');
      router.push(`/admin/bulk-images/${data.batch.id}` as Href);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not create the batch.');
    } finally {
      setSaving(false);
    }
  };

  const input = [styles.input, { borderColor: colors.homeLine, color: colors.homeInk, backgroundColor: colors.homeSurface }];
  const legend = [
    { label: 'Done', color: colors.owned },
    { label: 'Working', color: colors.homeCoral },
    { label: 'Needs you', color: colors.wanted },
    { label: 'Problems', color: colors.destructive },
  ];

  return (
    <>
      <Stack.Screen options={{ title: 'Bulk Image Matcher' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">

        {/* 1. Needs you */}
        {!loading && !error && ny.photos > 0 && (
          <View testID="needs-you" style={[styles.card, styles.needsYou, { backgroundColor: colors.homeSurface, borderColor: colors.homeCoral }]}>
            <Text style={[styles.eyebrow, { color: colors.homeCoralDeep }]}>NEEDS YOU</Text>
            <Text style={[styles.bigCount, { color: colors.homeInk }]}>{plural(ny.photos, 'photo')}</Text>
            <Text style={[styles.note, { color: colors.homeMuted }]}>
              {[
                ny.toCheck > 0 ? plural(ny.toCheck, 'match', 'matches') + ' to check' : null,
                ny.problems > 0 ? plural(ny.problems, 'problem') : null,
                `across ${plural(ny.batches, 'batch', 'batches')}`,
              ].filter(Boolean).join(' · ')}
            </Text>
            {ny.stillMatching > 0 && (
              <View testID="still-matching" style={[styles.strip, { backgroundColor: colors.homeAqua }]}>
                <ActivityIndicator size="small" color={colors.homeCoral} />
                <Text style={[styles.note, { color: colors.homeInk, flex: 1 }]}>
                  {ny.stillMatching.toLocaleString()} more still matching. You can start now.
                </Text>
              </View>
            )}
            {ny.firstBatchId && (
              <Button label="Start checking" icon="check-circle" testID="start-checking"
                onPress={() => router.push(`/admin/bulk-images/${ny.firstBatchId}` as Href)} />
            )}
          </View>
        )}

        {/* 2. + New batch */}
        {!showForm ? (
          <Button label="New batch" icon="plus" variant="secondary" testID="new-batch" onPress={() => setShowForm(true)}
            style={{ borderColor: colors.homeCoral }} />
        ) : (
          <View testID="new-batch-form" style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <Text style={[styles.h2, { color: colors.homeInk }]}>New batch</Text>
            <Text style={[styles.label, { color: colors.homeInk }]}>Title</Text>
            <TextInput style={input} value={form.title} onChangeText={(title) => setForm((f) => ({ ...f, title }))}
              placeholder="e.g. Paris trip, November" placeholderTextColor={colors.homeMuted} />
            <Text style={[styles.label, { color: colors.homeInk }]}>Who supplied the photos?</Text>
            <TextInput style={input} value={form.supplierName} onChangeText={(supplierName) => setForm((f) => ({ ...f, supplierName }))}
              placeholder="Name of the photographer or collector" placeholderTextColor={colors.homeMuted} />
            <Text style={[styles.label, { color: colors.homeInk }]}>Set (optional)</Text>
            <TextInput style={input} value={form.sets} onChangeText={(sets) => setForm((f) => ({ ...f, sets }))}
              placeholder="e.g. Beauty and the Beast — searched first for every photo; separate several with commas"
              placeholderTextColor={colors.homeMuted} />
            <Text style={[styles.label, { color: colors.homeInk }]}>Permission basis</Text>
            <View style={styles.chips}>
              {BASES.map((b) => {
                const on = form.permissionBasis === b.key;
                return (
                  <Pressable key={b.key} onPress={() => setForm((f) => ({ ...f, permissionBasis: b.key }))}
                    accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={{ top: 4, bottom: 4 }}
                    style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
                    <Text style={{ color: colors.homeInk, fontFamily: 'Inter_500Medium', fontSize: 13 }}>{b.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={[styles.label, { color: colors.homeInk }]}>Licence (optional)</Text>
            <TextInput style={input} value={form.licence} onChangeText={(licence) => setForm((f) => ({ ...f, licence }))}
              placeholder="e.g. Perpetual, non-exclusive catalogue use" placeholderTextColor={colors.homeMuted} />
            <Text style={[styles.label, { color: colors.homeInk }]}>Notes (optional)</Text>
            <TextInput style={[...input, { minHeight: 60 }]} multiline value={form.permissionNotes}
              onChangeText={(permissionNotes) => setForm((f) => ({ ...f, permissionNotes }))}
              placeholder="Where the permission is recorded (email date, agreement…)" placeholderTextColor={colors.homeMuted} />
            <View style={styles.switchRow}>
              <Switch value={form.permissionPublicDisplay}
                accessibilityLabel="The supplier allows these photos to be shown publicly in PinHunt"
                onValueChange={(permissionPublicDisplay) => setForm((f) => ({ ...f, permissionPublicDisplay }))} />
              <Text style={[styles.switchLabel, { color: colors.homeInk }]}>
                The supplier allows these photos to be shown publicly in PinHunt
              </Text>
            </View>
            {!form.permissionPublicDisplay && (
              <Text style={[styles.note, { color: colors.wanted }]}>
                Without this, photos can be matched but not published.
              </Text>
            )}
            {formError && <Text style={[styles.note, { color: colors.destructive }]}>{formError}</Text>}
            <View style={styles.row}>
              <TouchableOpacity style={[styles.secondary, { borderColor: colors.homeLine }]} onPress={() => setShowForm(false)} accessibilityRole="button">
                <Text style={{ color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.primary, { flex: 1, backgroundColor: colors.homeCoral }]} onPress={create} disabled={saving} accessibilityRole="button">
                {saving ? <ActivityIndicator color={colors.homeSurface} /> :
                  <Text style={[styles.primaryLabel, { color: colors.homeSurface }]}>Create batch</Text>}
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* 3. Your batches */}
        <Text style={[styles.section, { color: colors.homeInk }]} accessibilityRole="header">Your batches</Text>
        {loading ? <ActivityIndicator style={{ marginTop: 16 }} color={colors.homeCoral} /> : error ? (
          <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>
        ) : batches.length === 0 ? (
          <Text style={[styles.note, { color: colors.homeMuted }]}>No batches yet.</Text>
        ) : (
          <>
            {batches.map((b) => {
              const p = batchProgress(b.summary);
              const segments = [
                { key: 'done', n: p.done, color: colors.owned },
                { key: 'working', n: p.working, color: colors.homeCoral },
                { key: 'needs', n: p.toCheck, color: colors.wanted },
                { key: 'problems', n: p.problems, color: colors.destructive },
              ].filter((x) => x.n > 0);
              const pill = p.needsYou > 0
                ? <Chip label={`${p.needsYou.toLocaleString()} need you`} tone="wanted" size="sm" />
                : p.working > 0
                  ? <Chip label="Working" tone="coral" size="sm" />
                  : <Chip label="All done" tone="owned" size="sm" icon="check" />;
              const meta = [
                plural(p.total, 'photo'),
                `${p.done.toLocaleString()} done`,
                p.readyToPublish > 0 ? `${p.readyToPublish.toLocaleString()} ready to publish` : null,
                formatDate(b.created_at, 'short', { market }),
                b.permission_public_display ? null : 'not publishable',
              ].filter(Boolean).join(' · ');
              return (
                <TouchableOpacity key={b.id} testID={`batch-${b.id}`} onPress={() => router.push(`/admin/bulk-images/${b.id}` as Href)}
                  accessibilityRole="button"
                  // The card is one accessible element, so its parts are read from here (VoiceOver
                  // would skip a label on the bar inside it).
                  accessibilityLabel={[
                    b.title,
                    p.needsYou > 0 ? `${p.needsYou.toLocaleString()} need you` : p.working > 0 ? 'Working' : 'All done',
                    `Progress: ${p.done} done, ${p.working} working, ${p.toCheck} need you, ${p.problems} problems`,
                    meta,
                  ].join('. ')}
                  style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                  <View style={styles.rowBetween}>
                    <Text style={[styles.h2, { color: colors.homeInk, flex: 1 }]} numberOfLines={1}>{b.title}</Text>
                    {pill}
                    <Feather name="chevron-right" size={18} color={colors.homeMuted} />
                  </View>
                  <View style={[styles.bar, { backgroundColor: colors.homeAqua }]}>
                    {segments.map((x) => <View key={x.key} style={{ flex: x.n, backgroundColor: x.color }} />)}
                  </View>
                  <Text style={[styles.meta, { color: colors.homeInk }]}>{meta}</Text>
                </TouchableOpacity>
              );
            })}
            <View style={styles.legend} testID="batch-legend">
              {legend.map((l) => (
                <View key={l.label} style={styles.legendItem}>
                  <View style={[styles.dot, { backgroundColor: l.color }]} />
                  <Text style={[styles.meta, { color: colors.homeMuted }]}>{l.label}</Text>
                </View>
              ))}
            </View>
          </>
        )}

        {/* 4. Live photos */}
        <View testID="live-photos-card" style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <Pressable onPress={() => router.push(LIVE as Href)} accessibilityRole="button" accessibilityLabel="Live photos"
            accessibilityHint="Photos on pin pages, and the seller pull" style={[styles.rowBetween, { minHeight: 44 }]}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.h2, { color: colors.homeInk }]}>Live photos</Text>
              <Text style={[styles.meta, { color: colors.homeMuted }]}>Photos on pin pages, and the seller pull.</Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.homeMuted} />
          </Pressable>
          <View style={styles.tiles}>
            {[
              { key: 'today', label: 'Today', n: today, href: `${LIVE}?filter=today` },
              { key: 'ebay', label: 'To check', n: toCheck, href: `${LIVE}?filter=ebay` },
              // An upper bound (a pin given another picture since still counts), so "Published", not "All live".
              { key: 'all', label: 'Published', n: published, href: `${LIVE}?filter=all` },
            ].map((t) => (
              <Pressable key={t.key} testID={`live-tile-${t.key}`} onPress={() => router.push(t.href as Href)}
                accessibilityRole="button" accessibilityLabel={t.n === null ? t.label : `${t.label}: ${t.n.toLocaleString()}`}
                style={[styles.tile, { backgroundColor: colors.homeAqua }]}>
                {t.n === null
                  ? <Feather name="arrow-right" size={20} color={colors.homeInk} style={{ marginVertical: 3 }} />
                  : <Text style={[styles.tileNum, { color: colors.homeInk }]}>{t.n.toLocaleString()}</Text>}
                <Text style={[styles.meta, { color: colors.homeMuted }]}>{t.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: Platform.OS === 'web' ? 32 : 48, maxWidth: 900, width: '100%', alignSelf: 'center' },
  card: { borderWidth: 1, borderRadius: radius.lg, padding: 14, gap: 8 },
  needsYou: { borderWidth: 2, gap: 6 },
  eyebrow: { fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 1 },
  bigCount: { fontSize: 28, fontFamily: 'Inter_700Bold' },
  strip: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 8, marginVertical: 2 },
  section: { fontSize: 18, fontFamily: 'Inter_700Bold', marginTop: 8 },
  h2: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  label: { fontSize: 13, fontFamily: 'Inter_600SemiBold', marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, fontFamily: 'Inter_400Regular', minHeight: 44 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, minHeight: 36, justifyContent: 'center' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  switchLabel: { flex: 1, fontSize: 13, fontFamily: 'Inter_500Medium' },
  note: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  row: { flexDirection: 'row', gap: 10, marginTop: 8 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  bar: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, paddingHorizontal: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tiles: { flexDirection: 'row', gap: 8 },
  tile: { flex: 1, minHeight: 64, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, gap: 2, justifyContent: 'center' },
  tileNum: { fontSize: 20, fontFamily: 'Inter_700Bold' },
  primary: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', borderRadius: 10, minHeight: 44, paddingHorizontal: 16 },
  primaryLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  secondary: { borderWidth: 1, borderRadius: 10, minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, alignItems: 'center' },
});
