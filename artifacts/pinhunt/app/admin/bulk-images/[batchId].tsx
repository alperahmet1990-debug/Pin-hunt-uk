/**
 * Admin Bulk Image Matcher — one batch (App Creator only, staging first).
 *
 *   Dashboard  counts for every stage, auto-refreshing while work runs.
 *   Upload     drag-and-drop (web) or choose photos; a few at a time.
 *   Review     one photo at a time beside its best catalogue match. Enter
 *              confirms, 1–5 picks another candidate, S skips, F flags,
 *              / searches the catalogue. Advances automatically.
 *   Publish    Pixian results to approve, re-match, or crop to the pin and
 *              clean again (photos with neighbouring pins in frame).
 *   Problems   failed steps (retry only that step), skipped photos.
 *
 * Everything lives on the server, so closing the page loses nothing:
 * opening the batch again resumes matching and clean-up.
 *
 * Pin & Pop images appear only here, as admin-only matching references
 * (migration 042) — they are never published or shown to collectors.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity,
  useWindowDimensions, View, type GestureResponderEvent,
} from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { isSafeListingUrl } from '@/utils/safeListingUrl';
import {
  filesToUploads, pickPhotos, uploadAll, type PendingUpload, type UploadOutcome,
} from '@/utils/bulkImageUpload';

// ── Types (shapes from routes/bulk-images.ts) ────────────────────────────────

type Status = 'uploaded' | 'matching' | 'suggested' | 'unmatched' | 'flagged' | 'skipped'
  | 'confirmed' | 'cleaning' | 'cleaned' | 'published' | 'failed';
type Band = 'confident' | 'possible' | 'uncertain' | 'none';

interface ListItem {
  id: string;
  status: Status;
  failed_stage: 'match' | 'clean' | 'publish' | null;
  error: string | null;
  original_filename: string | null;
  originalUrl: string | null;
  cleanedUrl: string | null;
  top_confidence: number | null;
  match_band: Band | null;
  matched_pinhunt_id: string | null;
  matchedTitle: string | null;
  topCandidate: { pinhuntId: string; title: string; imageUrl?: string | null } | null;
  match_verified?: boolean;
  pixian_calls: number;
  published_image_url: string | null;
  /** A group photo split into this many single pins (it's skipped, its pins are reviewed). */
  splitPins?: number | null;
}
interface Summary {
  total: number;
  awaitingMatching: number;
  awaitingReview: number;
  confirmed: number;
  cleaned: number;
  awaitingPublish: number;
  published: number;
  counts: Record<Status, number>;
  failedByStage: Record<string, number>;
}
export interface BatchAccuracy {
  at: string; checked: number; top1: number; top5: number; errors: number;
  /** The check stopped early (the daily AI limit), with how many photos it didn't reach. */
  stopped?: string; notChecked?: number;
  misses: Array<{ itemId: string; filename: string | null; expected: { pinhuntId: string; title: string | null }; got: { pinhuntId: string; title: string; confidence: number } | null; rank: number | null }>;
}
/** Server-side "Publish all" (routes/bulk-images.ts → services/bulkImages/publishQueue.ts). */
export interface PublishProgress {
  running: boolean; total: number; published: number; needsReplaceDecision: number; failed: number;
  startedAt: string; finishedAt: string | null; lastError: string | null;
}
interface Services { matching: boolean; pixian: boolean; pixianTestMode?: boolean }
interface BatchData {
  batch: {
    id: string; title: string; supplier_name: string; permission_public_display: boolean; permission_notes?: string | null;
    stats?: { setHints?: string[]; accuracy?: BatchAccuracy; tokens?: { input: number; output: number } };
  };
  accuracyRunning?: boolean;
  summary: Summary;
  running: { match: boolean; clean: boolean };
  paused: { match?: string; clean?: string };
  services: Services;
  publishing?: PublishProgress | null;
  items: ListItem[];
}
/** GET /batches/:id/summary: counts only, polled while work runs. */
interface SummaryData {
  summary: Summary; running: { match: boolean; clean: boolean }; accuracyRunning?: boolean;
  paused: { match?: string; clean?: string }; publishing?: PublishProgress | null; services: Services;
}

/** Polling interval while something is working (none when idle). */
export const POLL_MS = 10_000;

/** A batch filled by the authorised-seller script (scripts/seller-images.mjs queue), not by uploads here. */
export function isSellerBatch(batch: { permission_notes?: string | null }): boolean {
  return /^Authorised seller\b/.test(batch.permission_notes ?? '');
}

/** What changing means for the page: counts, or the state of a background run. */
function summaryKey(d: Pick<SummaryData, 'summary' | 'running' | 'accuracyRunning' | 'publishing'>): string {
  return JSON.stringify([d.summary.counts, d.running, !!d.accuracyRunning, d.publishing?.running ?? false, d.publishing?.published ?? 0, d.publishing?.failed ?? 0]);
}
interface Candidate {
  pinhuntId: string;
  title: string;
  collection: string;
  brand: string;
  edition: string | null;
  characters: string[];
  imageUrl: string | null;
  confidence?: number;
  reasoning?: string;
  releaseYear?: number | null;
  limitedEditionSize?: number | null;
  origin?: string | null;
  /** Listing-first text score (seller imports). */
  score?: number | null;
}
interface PinAndPopRef { externalId?: string; imageUrl?: string; pageUrl?: string }
/** What an authorised seller's listing said about the photo (seller imports only). */
interface ListingInfo {
  source: string;
  externalId: string;
  url: string | null;
  title: string | null;
  itemSpecifics: Record<string, string[]>;
  photoPosition: number;
  read: {
    pinName: string | null; characters: string[]; franchise: string | null; year: number | null;
    editionType: string | null; editionSize: number | null; location: string | null; series: string | null; set: string | null;
  };
  check: string | null;
  candidates: Candidate[];
}
interface ItemDetail {
  item: ListItem & { candidates: Candidate[]; match_verified: boolean; review_notes: string | null };
  pinAndPop: Record<string, PinAndPopRef>;
  listing?: ListingInfo | null;
  /** The photo shows several pins (a set or group shot). */
  multiPin?: boolean;
  /** This photo is one pin cut from a group photo: which one. */
  splitFrom?: { index: number; of: number } | null;
  /** It can be split into one photo per pin now. */
  canSplit?: boolean;
}
/** POST /items/:id/split/preview: the pins found, as fractions of the photo. */
interface SplitPreview {
  boxes: Array<{ box: { x: number; y: number; w: number; h: number }; label: string }>;
  truncated: boolean;
  width: number;
  height: number;
}
interface SearchResults {
  results: Candidate[];
  pinAndPop: Record<string, PinAndPopRef>;
  /** Set when the search was a pasted Pin & Pop link. */
  pinAndPopLink?: { id: string; found: boolean; pageUrl: string };
}

/** "2024 · LE 400 · Disney Employee Center": the details that tell series siblings apart. */
function pinFacts(c: Candidate): string {
  return [c.releaseYear, c.limitedEditionSize ? `LE ${c.limitedEditionSize}` : c.edition, c.origin].filter(Boolean).join(' · ');
}

function openLink(url: string) {
  if (!isSafeListingUrl(url)) return;
  if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
  else Linking.openURL(url).catch(() => {});
}

/** A small "View on Pin & Pop ↗" (or any) link. */
function LinkText({ url, label }: { url: string; label: string }) {
  const colors = useColors();
  if (!isSafeListingUrl(url)) return null;
  return (
    <Pressable onPress={() => openLink(url)} accessibilityRole="link" hitSlop={6}>
      <Text style={[styles.meta, { color: colors.homeCoral, textDecorationLine: 'underline' }]}>{label} ↗</Text>
    </Pressable>
  );
}

const REVIEW: Status[] = ['suggested', 'unmatched', 'flagged'];
const WORKING: Status[] = ['uploaded', 'matching', 'confirmed', 'cleaning'];
type Tab = 'review' | 'publish' | 'problems';

// ── API helper ───────────────────────────────────────────────────────────────

function useApi() {
  const { session } = useAuth();
  const token = session?.access_token;
  return useCallback(async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status, data });
    return data as T;
  }, [token]);
}

// ── Screen ───────────────────────────────────────────────────────────────────

export default function BulkImageBatchScreen() {
  const colors = useColors();
  const { batchId } = useLocalSearchParams<{ batchId: string }>();
  const { session } = useAuth();
  const api = useApi();

  const [data, setData] = useState<BatchData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('review');
  const [toolsOpen, setToolsOpen] = useState<boolean | null>(null);
  const lastKey = useRef('');

  const load = useCallback(async () => {
    try {
      const d = await api<BatchData>(`/admin/bulk-images/batches/${batchId}`);
      lastKey.current = summaryKey(d);
      setData(d);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the batch.');
    }
  }, [api, batchId]);

  // Resume background work whenever the batch is opened.
  useEffect(() => {
    if (!session?.access_token) return;
    api(`/admin/bulk-images/batches/${batchId}/process`, { method: 'POST', body: {} }).catch(() => {});
    load();
  }, [session?.access_token, api, batchId, load]);

  // While something is working: a counts-only request every 10 s, and the full
  // batch only when the counts change. Nothing at all when idle.
  const working = !!data && (
    data.items.some((i) => WORKING.includes(i.status)) || data.running.match || data.running.clean
    || !!data.accuracyRunning || !!data.publishing?.running
  );
  useEffect(() => {
    if (!working) return;
    const t = setInterval(async () => {
      try {
        const sum = await api<SummaryData>(`/admin/bulk-images/batches/${batchId}/summary`);
        if (summaryKey(sum) !== lastKey.current) load();
      } catch { /* the next tick tries again */ }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [working, api, batchId, load]);

  /** Optimistic local change so review can move on without waiting. */
  const patchItem = useCallback((id: string, patch: Partial<ListItem>) => {
    setData((d) => d && { ...d, items: d.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
  }, []);

  if (!data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.homeBackground }]}>
        <Stack.Screen options={{ title: 'Batch' }} />
        {error ? <Text style={{ color: colors.destructive }}>{error}</Text> : <ActivityIndicator color={colors.homeCoral} />}
      </View>
    );
  }

  const s = data.summary;
  const problems = s.counts.failed + s.counts.skipped;
  const seller = isSellerBatch(data.batch);
  const showTools = toolsOpen ?? !seller;

  return (
    <>
      <Stack.Screen options={{ title: data.batch.title }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <Text style={[styles.meta, { color: colors.homeMuted }]}>
          Supplied by {data.batch.supplier_name}
          {data.batch.permission_public_display ? '' : ' · no public display permission — photos can\'t be published'}
        </Text>

        <StageBar summary={s} running={data.running} publishing={data.publishing ?? null} tab={tab} onTab={setTab} />

        {!data.services.matching && <Notice text="AI matching isn't configured on this server — photos will wait as uploaded." />}
        {!data.services.pixian && <Notice text="Pixian isn't configured on this server — confirmed photos will wait for clean-up." />}
        {data.paused.match && <Notice text={data.paused.match} />}
        {data.paused.clean && <Notice text={data.paused.clean} />}

        {tab === 'review' && <ReviewPanel batchId={data.batch.id} items={data.items} patchItem={patchItem} reload={load} />}
        {tab === 'publish' && (
          <PublishPanel batchId={data.batch.id} items={data.items.filter((i) => i.status === 'cleaned' || i.status === 'confirmed' || i.status === 'cleaning')}
            canPublish={data.batch.permission_public_display} services={data.services} publishing={data.publishing ?? null}
            patchItem={patchItem} reload={load} />
        )}
        {tab === 'problems' && <ProblemsPanel batchId={data.batch.id} items={data.items} reload={load} />}

        <Pressable onPress={() => setToolsOpen(!showTools)} accessibilityRole="button">
          <Text style={[styles.meta, { color: colors.homeCoral }]}>{showTools ? 'Hide' : 'Show'} batch tools (sets, accuracy check{seller ? '' : ', upload'})</Text>
        </Pressable>
        {showTools && (
          <View style={{ gap: 12 }}>
            {data.batch.stats?.tokens && (
              <Text style={[styles.meta, { color: colors.homeMuted }]}>
                AI tokens used: {data.batch.stats.tokens.input.toLocaleString()} in / {data.batch.stats.tokens.output.toLocaleString()} out
              </Text>
            )}
            <SetsPanel batchId={data.batch.id} sets={data.batch.stats?.setHints ?? []} reload={load} />
            <AccuracyPanel
              batchId={data.batch.id}
              report={data.batch.stats?.accuracy ?? null}
              running={!!data.accuracyRunning}
              answered={data.items.filter((i) => ANSWERED.includes(i.status) && !!i.matched_pinhunt_id).length}
              reload={load}
            />
            {/* Seller batches come from the seller script, not from uploads here. */}
            {!seller && <UploadPanel batchId={data.batch.id} token={session?.access_token} onUploaded={load} />}
          </View>
        )}
        {problems > 0 && tab !== 'problems' && (
          <Text style={[styles.meta, { color: colors.homeMuted }]}>{problems} in Problems.</Text>
        )}
      </ScrollView>
    </>
  );
}

/**
 * Where the batch is: one bar, Matching → Review → Clean → Publish → Done,
 * plus Problems. Review, Publish and Problems open their view.
 */
function StageBar({ summary: s, running, publishing, tab, onTab }: {
  summary: Summary; running: { match: boolean; clean: boolean }; publishing: PublishProgress | null;
  tab: Tab; onTab: (t: Tab) => void;
}) {
  const colors = useColors();
  const problems = s.counts.failed + s.counts.skipped;
  const stages: Array<{ key: string; label: string; n: number; color: string; tab?: Tab; busy?: boolean }> = [
    { key: 'match', label: 'Matching', n: s.awaitingMatching, color: colors.homeMuted, busy: running.match },
    { key: 'review', label: 'Review', n: s.awaitingReview, color: colors.wanted, tab: 'review' },
    { key: 'clean', label: 'Cleaning', n: s.counts.confirmed + s.counts.cleaning, color: colors.homeCoral, tab: 'publish', busy: running.clean },
    { key: 'publish', label: 'Publish', n: s.awaitingPublish, color: colors.homeCoral, tab: 'publish', busy: !!publishing?.running },
    { key: 'done', label: 'Published', n: s.published, color: colors.owned },
    { key: 'problems', label: 'Problems', n: problems, color: colors.destructive, tab: 'problems' },
  ];
  const total = Math.max(1, stages.reduce((n, x) => n + x.n, 0));
  return (
    <View style={{ gap: 6 }}>
      <View style={[styles.stageTrack, { backgroundColor: colors.homeAqua }]} accessibilityLabel="Batch progress">
        {stages.filter((x) => x.n > 0).map((x) => (
          <View key={x.key} style={{ flex: x.n / total, backgroundColor: x.color }} />
        ))}
      </View>
      <View style={styles.rowWrap}>
        {stages.map((x) => {
          const on = !!x.tab && x.tab === tab && (x.key !== 'clean' || tab !== 'publish');
          const label = `${x.label} ${x.n}`;
          return x.tab ? (
            <Pressable key={x.key} onPress={() => onTab(x.tab!)} accessibilityRole="tab" accessibilityState={{ selected: on }}
              style={[styles.stageChip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
              <View style={[styles.stageDot, { backgroundColor: x.color }]} />
              <Text style={[styles.meta, { color: colors.homeInk, fontFamily: on ? 'Inter_600SemiBold' : 'Inter_400Regular' }]}>{label}</Text>
              {x.busy ? <ActivityIndicator size="small" color={colors.homeCoral} /> : null}
            </Pressable>
          ) : (
            <View key={x.key} style={[styles.stageChip, { borderColor: 'transparent' }]}>
              <View style={[styles.stageDot, { backgroundColor: x.color }]} />
              <Text style={[styles.meta, { color: colors.homeMuted }]}>{label}</Text>
              {x.busy ? <ActivityIndicator size="small" color={colors.homeCoral} /> : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

// ── Sets and accuracy ────────────────────────────────────────────────────────

/** Photos with the reviewer's answer: what the accuracy check re-matches. */
export const ANSWERED: Status[] = ['confirmed', 'cleaning', 'cleaned', 'published'];

/** Sets searched first for every photo in the batch (typed here, or learned from two confirmations). */
function SetsPanel({ batchId, sets, reload }: { batchId: string; sets: string[]; reload: () => void }) {
  const colors = useColors();
  const api = useApi();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ sets: string[]; rematching: number }>(`/admin/bulk-images/batches/${batchId}/sets`, { method: 'POST', body: { sets: text } });
      setNote(r.rematching > 0 ? `Matching ${r.rematching} photo${r.rematching === 1 ? '' : 's'} again with ${r.sets.length ? 'these sets' : 'no set'} searched first.` : null);
      setEditing(false);
      reload();
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not save the sets.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, gap: 8 }]}>
      <Text style={[styles.meta, { color: colors.homeInk }]}>
        {sets.length ? `Searched first: ${sets.join(' · ')}` : 'No set yet. If these photos come from one set, name it so it\'s searched first. The batch also learns a set once two confirmed photos come from it.'}
      </Text>
      {editing ? (
        <>
          <TextInput
            value={text} onChangeText={setText} autoFocus
            placeholder="e.g. Beauty and the Beast — separate several with commas"
            placeholderTextColor={colors.homeMuted}
            style={[styles.input, { color: colors.homeInk, borderColor: colors.homeLine }]}
          />
          <View style={styles.row}>
            <Btn kind="primary" label={busy ? 'Saving…' : 'Save sets'} onPress={save} disabled={busy} />
            <Btn label="Cancel" onPress={() => setEditing(false)} disabled={busy} />
          </View>
        </>
      ) : (
        <View style={styles.row}>
          <Btn label={sets.length ? 'Change sets' : 'Name the set'} onPress={() => { setText(sets.join(', ')); setEditing(true); }} />
        </View>
      )}
      {note ? <Text style={[styles.meta, { color: colors.homeMuted }]}>{note}</Text> : null}
    </View>
  );
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');

/** Re-match the confirmed photos without changing them; right first / top 5 and the misses. */
function AccuracyPanel({ batchId, report, running, answered, reload }: {
  batchId: string; report: BatchAccuracy | null; running: boolean; answered: number; reload: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [error, setError] = useState<string | null>(null);
  if (!answered && !report) return null;
  const start = async () => {
    setError(null);
    try {
      await api(`/admin/bulk-images/batches/${batchId}/accuracy`, { method: 'POST', body: {} });
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the check.');
    }
  };
  return (
    <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, gap: 8 }]}>
      <View style={styles.row}>
        <Btn label={running ? 'Checking…' : `Accuracy check (${answered})`} onPress={start} disabled={running || !answered} />
        <Text style={[styles.meta, { color: colors.homeMuted, flex: 1 }]}>
          Matches your confirmed photos again without changing them (about 3 AI calls each).
        </Text>
      </View>
      {report ? (
        <>
          <Text style={[styles.meta, { color: colors.homeInk }]}>
            Last check: right first {report.top1} of {report.checked} ({pct(report.top1, report.checked)}), in the top 5 {report.top5} ({pct(report.top5, report.checked)})
            {report.errors ? ` · ${report.errors} couldn't be checked` : ''} · {new Date(report.at).toLocaleString()}
          </Text>
          {report.stopped ? (
            <Text style={[styles.meta, { color: colors.wanted }]}>
              Stopped early: {report.stopped}{report.notChecked ? ` ${report.notChecked} photo${report.notChecked === 1 ? '' : 's'} not checked.` : ''}
            </Text>
          ) : null}
          {report.misses.map((m) => (
            <Text key={m.itemId} style={[styles.meta, { color: colors.homeMuted }]}>
              {m.filename ?? m.itemId}: you chose {m.expected.title ?? m.expected.pinhuntId} — matching put {m.got ? `${m.got.title} (${m.got.confidence}%)` : 'nothing'} first
              {m.rank ? `; yours came #${m.rank}` : '; yours wasn\'t in the top 5'}
            </Text>
          ))}
        </>
      ) : null}
      {error ? <Text style={[styles.meta, { color: colors.destructive }]}>{error}</Text> : null}
    </View>
  );
}

// ── Small pieces ─────────────────────────────────────────────────────────────

function Notice({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View style={[styles.notice, { borderColor: colors.wanted }]}>
      <Feather name="alert-circle" size={14} color={colors.wanted} />
      <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>{text}</Text>
    </View>
  );
}

function Btn({ label, onPress, kind = 'secondary', disabled, icon }: {
  label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean;
  icon?: React.ComponentProps<typeof Feather>['name'];
}) {
  const colors = useColors();
  const bg = kind === 'primary' ? colors.homeCoral : 'transparent';
  const fg = kind === 'primary' ? colors.homeHeroText : kind === 'danger' ? colors.destructive : colors.homeInk;
  const border = kind === 'primary' ? colors.homeCoral : kind === 'danger' ? colors.destructive : colors.homeLine;
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled}
      style={[styles.btn, { backgroundColor: bg, borderColor: border, opacity: disabled ? 0.5 : 1 }]}>
      {icon && <Feather name={icon} size={14} color={fg} />}
      <Text style={{ color: fg, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
    </TouchableOpacity>
  );
}

function BandBadge({ band, confidence }: { band: Band | null; confidence?: number | null }) {
  const colors = useColors();
  const map: Record<Band, { label: string; color: string }> = {
    confident: { label: 'Confident', color: colors.owned },
    possible: { label: 'Possible', color: colors.wanted },
    uncertain: { label: 'Uncertain', color: colors.destructive },
    none: { label: 'No match', color: colors.destructive },
  };
  const m = map[band ?? 'none'];
  return (
    <View style={[styles.badge, { borderColor: m.color, backgroundColor: m.color + '18' }]}>
      <Text style={{ color: m.color, fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>
        {m.label}{confidence != null ? ` · ${confidence}%` : ''}
      </Text>
    </View>
  );
}

// ── Upload ───────────────────────────────────────────────────────────────────

function UploadPanel({ batchId, token, onUploaded }: { batchId: string; token?: string; onUploaded: () => void }) {
  const colors = useColors();
  const dropRef = useRef<View>(null);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [results, setResults] = useState<Record<string, { outcome: UploadOutcome; error?: string }>>({});
  const [uploading, setUploading] = useState(false);

  const start = useCallback(async (uploads: PendingUpload[]) => {
    if (!token || uploads.length === 0) return;
    setPending((p) => [...p.filter((x) => !uploads.some((u) => u.key === x.key)), ...uploads]);
    setUploading(true);
    let sinceRefresh = 0;
    await uploadAll(batchId, token, uploads, (key, outcome, error) => {
      setResults((r) => ({ ...r, [key]: { outcome, error } }));
      if (++sinceRefresh >= 5) { sinceRefresh = 0; onUploaded(); }
    });
    setUploading(false);
    onUploaded();
  }, [batchId, token, onUploaded]);

  // Web drag-and-drop onto the panel (react-native-web renders a div).
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = dropRef.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    const over = (e: DragEvent) => { e.preventDefault(); setDragging(true); };
    const leave = () => setDragging(false);
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      if (e.dataTransfer?.files) start(filesToUploads(e.dataTransfer.files));
    };
    node.addEventListener('dragover', over);
    node.addEventListener('dragleave', leave);
    node.addEventListener('drop', drop);
    return () => {
      node.removeEventListener('dragover', over);
      node.removeEventListener('dragleave', leave);
      node.removeEventListener('drop', drop);
    };
  }, [start]);

  const done = pending.filter((p) => results[p.key]);
  const failed = pending.filter((p) => results[p.key]?.outcome === 'failed');
  const dupes = pending.filter((p) => results[p.key]?.outcome === 'duplicate').length;

  return (
    <View ref={dropRef}
      style={[styles.drop, { borderColor: dragging ? colors.homeCoral : colors.homeLine, backgroundColor: dragging ? colors.homeAqua : colors.homeSurface }]}>
      <Feather name="upload-cloud" size={22} color={colors.homeCoral} />
      <Text style={[styles.dropTitle, { color: colors.homeInk }]}>
        {Platform.OS === 'web' ? 'Drop pin photos here' : 'Add pin photos'}
      </Text>
      <Text style={[styles.meta, { color: colors.homeMuted, textAlign: 'center' }]}>
        One pin per photo. Photos already in this batch are recognised and skipped.
      </Text>
      <Btn label="Choose photos" icon="image" onPress={async () => start(await pickPhotos())} disabled={uploading} />
      {pending.length > 0 && (
        <Text style={[styles.meta, { color: colors.homeInk }]}>
          {uploading ? 'Uploading… ' : ''}{done.length}/{pending.length} sent
          {dupes ? ` · ${dupes} already in batch` : ''}{failed.length ? ` · ${failed.length} failed` : ''}
        </Text>
      )}
      {!uploading && failed.length > 0 && (
        <View style={{ alignItems: 'center', gap: 4 }}>
          <Text style={[styles.meta, { color: colors.destructive }]} numberOfLines={2}>
            {failed[0].name}: {results[failed[0].key]?.error}
          </Text>
          <Btn label={`Retry ${failed.length} failed upload${failed.length === 1 ? '' : 's'}`} icon="refresh-cw" onPress={() => start(failed)} />
        </View>
      )}
    </View>
  );
}

// ── Review ───────────────────────────────────────────────────────────────────

/**
 * One photo per screen: the seller's photo and the selected candidate's
 * reference picture side by side at the same size, the top candidates as a
 * thumbnail row (1–5), and the actions. Enter confirms (or skips a photo of
 * several pins), S skips, F flags, / opens search. Confident suggestions can
 * be confirmed together from a grid.
 */
function ReviewPanel({ batchId, items, patchItem, reload }: {
  batchId: string; items: ListItem[]; patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const { width, height } = useWindowDimensions();
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [gridOpen, setGridOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const searchRef = useRef<TextInput>(null);
  const detailCache = useRef(new Map<string, ItemDetail>());

  const queue = useMemo(() => items.filter((i) => REVIEW.includes(i.status)), [items]);
  const confident = useMemo(() => items.filter((i) => i.status === 'suggested' && i.match_band === 'confident' && i.match_verified !== false), [items]);

  // Keep the current photo while it's still in the queue; otherwise take the next.
  useEffect(() => {
    if (currentId && queue.some((i) => i.id === currentId)) return;
    setCurrentId(queue[0]?.id ?? null);
  }, [queue, currentId]);

  const fetchDetail = useCallback(async (id: string) => {
    const cached = detailCache.current.get(id);
    if (cached) return cached;
    const d = await api<ItemDetail>(`/admin/bulk-images/items/${id}`);
    detailCache.current.set(id, d);
    return d;
  }, [api]);

  useEffect(() => {
    setDetail(null);
    setSelected(0);
    setMoreOpen(false);
    setSearchOpen(false);
    setSearchResults(null);
    setQuery('');
    setActionError(null);
    setSplitOpen(false);
    if (!currentId) return;
    let live = true;
    fetchDetail(currentId).then((d) => { if (live) setDetail(d); }).catch((e) => live && setActionError(e.message));
    // Prefetch the next photo so advancing is instant.
    const idx = queue.findIndex((i) => i.id === currentId);
    const next = queue[idx + 1];
    if (next) fetchDetail(next.id).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId]);

  const advance = useCallback(() => {
    const idx = queue.findIndex((i) => i.id === currentId);
    setCurrentId(queue[idx + 1]?.id ?? queue.find((i) => i.id !== currentId)?.id ?? null);
  }, [queue, currentId]);

  const act = useCallback(async (path: string, body: unknown, patch: Partial<ListItem>) => {
    if (!currentId) return;
    setBusy(true);
    setActionError(null);
    try {
      await api(`/admin/bulk-images/items/${currentId}/${path}`, { method: 'POST', body });
      detailCache.current.delete(currentId);
      patchItem(currentId, patch);
      advance();
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }, [api, currentId, patchItem, advance, reload]);

  // The candidate row: the matcher's top 5, then (behind "More candidates")
  // the listing's own catalogue pins that aren't already shown.
  const top = detail?.item.candidates ?? [];
  const extra = (detail?.listing?.candidates ?? []).filter((c) => !top.some((t) => t.pinhuntId === c.pinhuntId));
  const row = moreOpen ? [...top, ...extra] : top;
  const current = row[selected];
  const multiPin = !!detail?.multiPin;

  const confirm = useCallback((c: Candidate | undefined, method?: 'manual_search') => {
    if (!c) return;
    act('confirm', { pinhuntId: c.pinhuntId, method }, { status: 'confirmed', matched_pinhunt_id: c.pinhuntId, matchedTitle: c.title });
  }, [act]);
  const skip = useCallback(() => act('skip', {}, { status: 'skipped' }), [act]);
  const flag = useCallback(() => act('flag', {}, { status: 'flagged' }), [act]);
  /** Back to the matching queue: it leaves Review and comes back once matched again. */
  const matchAgain = useCallback(() => act('rematch', {}, { status: 'uploaded' }), [act]);
  /** The photo was split: it leaves Review (skipped), and its pins arrive once matched. */
  const splitDone = useCallback(() => {
    if (!currentId) return;
    detailCache.current.delete(currentId);
    setSplitOpen(false);
    patchItem(currentId, { status: 'skipped' });
    advance();
    reload();
  }, [currentId, patchItem, advance, reload]);

  const search = useCallback(async () => {
    if (query.trim().length < 2) return;
    setSearching(true);
    try {
      setSearchResults(await api(`/admin/bulk-images/search?q=${encodeURIComponent(query.trim())}`));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  }, [api, query]);

  // Keyboard on web: Enter confirm (skip for a photo of several pins) · 1–5 pick · S skip · F flag · / search.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (busy || !detail || gridOpen || splitOpen) return;
      if (e.key === 'Enter') { e.preventDefault(); if (multiPin) skip(); else if (current) confirm(current); }
      else if (/^[1-5]$/.test(e.key) && Number(e.key) <= row.length) setSelected(Number(e.key) - 1);
      else if (e.key === 's' || e.key === 'S') skip();
      else if (e.key === 'f' || e.key === 'F') flag();
      else if (e.key === '/') { e.preventDefault(); setSearchOpen(true); setTimeout(() => searchRef.current?.focus(), 0); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, detail, gridOpen, splitOpen, row, current, multiPin, confirm, skip, flag]);

  const reviewed = items.filter((i) => ['confirmed', 'cleaning', 'cleaned', 'published', 'skipped'].includes(i.status)).length;
  // Two pictures side by side at the same size, fitting a laptop screen without scrolling.
  // On a wide screen the match details sit beside them (INFO_COLUMN), so the candidates
  // and the buttons stay above the fold at 1440×900; the height cap keeps it so on shorter windows.
  const wide = width >= 1000;
  const inner = Math.min(width, 1100) - 32 - 32;
  const side = Math.max(120, Math.min(380, height - 520,
    Math.floor(((wide ? inner - INFO_COLUMN - 16 : inner) - 16) / 2)));
  const refFor = (c: Candidate | undefined, refs: Record<string, PinAndPopRef>) =>
    !c ? { uri: null, caption: '' }
      : c.imageUrl ? { uri: c.imageUrl, caption: 'PinHunt catalogue photo' }
      : refs[c.pinhuntId]?.imageUrl ? { uri: refs[c.pinhuntId].imageUrl!, caption: `Pin & Pop reference #${refs[c.pinhuntId].externalId ?? '?'} · admin only` }
      : { uri: null, caption: 'No reference image' };

  const matchInfo = !detail ? null : current ? (
            <View style={{ gap: 3 }}>
              <View style={styles.rowWrap}>
                <BandBadge band={selected === 0 ? detail.item.match_band : null} confidence={current.confidence} />
                <Text style={[styles.meta, { color: detail.item.match_verified ? colors.owned : colors.wanted }]}>
                  {detail.item.match_verified ? 'Checked against reference pictures' : 'Not checked against a reference picture — compare carefully'}
                </Text>
              </View>
              <Text style={[styles.h3, { color: colors.homeInk }]} numberOfLines={2}>{current.title}</Text>
              <View style={styles.rowWrap}>
                <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={3}>
                  {current.pinhuntId} · {current.collection}{pinFacts(current) ? ` · ${pinFacts(current)}` : ''}
                </Text>
                {detail.pinAndPop[current.pinhuntId]?.pageUrl ? <LinkText url={detail.pinAndPop[current.pinhuntId].pageUrl!} label="Pin & Pop" /> : null}
              </View>
              {current.reasoning ? <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={4}>“{current.reasoning}”</Text> : null}
            </View>
          ) : (
            <Text style={[styles.meta, { color: colors.homeInk }]}>No likely catalogue match. Search below, skip, or flag.</Text>
          );

  return (
    <View style={{ gap: 10 }}>
      <View style={styles.rowWrap}>
        <Text style={[styles.meta, { color: colors.homeMuted }]}>
          {reviewed} reviewed · {queue.length} left
          {Platform.OS === 'web' ? '  ·  Enter confirm · 1–5 choose · S skip · F flag · / search' : ''}
        </Text>
        {confident.length > 0 && (
          <Btn kind="primary" icon="check-square" label={`Confirm all ${confident.length} confident…`} onPress={() => setGridOpen(true)} disabled={busy} />
        )}
      </View>

      {gridOpen && (
        <ConfidentGrid batchId={batchId} items={confident} onClose={() => setGridOpen(false)}
          onDone={(ids) => { ids.forEach((id) => patchItem(id, { status: 'confirmed' })); setGridOpen(false); reload(); }} />
      )}

      {!currentId ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>Nothing to review here right now.</Text>
      ) : !detail ? (
        actionError ? <Text style={{ color: colors.destructive }}>{actionError}</Text> : <ActivityIndicator color={colors.homeCoral} />
      ) : (
        <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, gap: 8 }]}>
          {detail.listing ? <ListingLine listing={detail.listing} /> : (
            <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{detail.item.original_filename}</Text>
          )}

          {detail.splitFrom && (
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              Pin {detail.splitFrom.index} of {detail.splitFrom.of}, cut from the seller's photo of several pins.
            </Text>
          )}

          {multiPin && !splitOpen && (
            <View style={[styles.notice, { borderColor: colors.destructive }]}>
              <Feather name="alert-triangle" size={14} color={colors.destructive} />
              <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
                {detail.canSplit
                  ? "This photo shows several pins: one photo of a set must not become one pin's photo. Split it into one photo per pin, or skip it (Enter)."
                  : "This photo shows several pins. Skip it (Enter): one photo of a set must not become one pin's photo."}
              </Text>
            </View>
          )}

          {splitOpen ? (
            <SplitPanel itemId={detail.item.id} photoUrl={detail.item.originalUrl} onCancel={() => setSplitOpen(false)} onDone={splitDone} />
          ) : (<>

          <View style={[styles.rowWrap, { alignItems: 'flex-start', gap: 16, flexWrap: wide ? 'nowrap' : 'wrap' }]}>
            <SidePhoto uri={detail.item.originalUrl} label="Seller's photo" size={side} />
            <SidePhoto uri={refFor(current, detail.pinAndPop).uri} label={selected === 0 ? 'Best match' : `Candidate ${selected + 1}`}
              caption={refFor(current, detail.pinAndPop).caption} size={side} />
            {wide && <View style={{ flex: 1, minWidth: 0, paddingTop: 22 }}>{matchInfo}</View>}
          </View>
          {!wide && matchInfo}

          {row.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {row.map((c, i) => {
                const ref = refFor(c, detail.pinAndPop);
                const on = i === selected;
                const fromListing = i >= top.length;
                return (
                  <Pressable key={c.pinhuntId} onPress={() => setSelected(i)} accessibilityLabel={`Candidate ${i + 1}: ${c.title}`}
                    style={[styles.thumb, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
                    <View style={[styles.thumbImg, { backgroundColor: colors.homeAqua }]}>
                      {ref.uri ? <Image source={{ uri: ref.uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                    </View>
                    <Text style={[styles.meta, { color: colors.homeInk, fontSize: 11 }]} numberOfLines={2}>{i < 5 ? `${i + 1}. ` : ''}{c.title}</Text>
                    <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]} numberOfLines={1}>
                      {fromListing ? 'From the listing' : `${c.confidence ?? '–'}%`}{pinFacts(c) ? ` · ${pinFacts(c)}` : ''}
                    </Text>
                  </Pressable>
                );
              })}
              {extra.length > 0 && !moreOpen && (
                <Pressable onPress={() => setMoreOpen(true)} style={[styles.thumb, styles.center, { borderColor: colors.homeLine }]}>
                  <Feather name="plus" size={16} color={colors.homeCoral} />
                  <Text style={[styles.meta, { color: colors.homeCoral, textAlign: 'center' }]}>More candidates ({extra.length})</Text>
                </Pressable>
              )}
            </ScrollView>
          )}

          <View style={styles.rowWrap}>
            {multiPin ? (
              <>
                <Btn kind="primary" icon="skip-forward" label="Skip (Enter)" onPress={skip} disabled={busy} />
                {detail.canSplit && <Btn icon="scissors" label="Split into pins…" onPress={() => setSplitOpen(true)} disabled={busy} />}
                <Btn icon="check" label="Confirm anyway" onPress={() => confirm(current)} disabled={busy || !current} />
              </>
            ) : (
              <>
                <Btn kind="primary" icon="check" label={selected === 0 ? 'Confirm match' : `Confirm candidate ${selected + 1}`}
                  onPress={() => confirm(current)} disabled={busy || !current} />
                <Btn icon="skip-forward" label="Skip" onPress={skip} disabled={busy} />
                {/* The matcher can miss a group photo: splitting stays one click away. */}
                {detail.canSplit && !detail.splitFrom && <Btn icon="scissors" label="Split…" onPress={() => setSplitOpen(true)} disabled={busy} />}
              </>
            )}
            <Btn icon="flag" label="Flag" onPress={flag} disabled={busy || detail.item.status === 'flagged'} />
            <Btn icon="refresh-cw" label="Match again" onPress={matchAgain} disabled={busy} />
            <Btn icon="search" label="Search" onPress={() => { setSearchOpen((o) => !o); setTimeout(() => searchRef.current?.focus(), 0); }} />
          </View>
          </>)}
          {actionError && <Text style={{ color: colors.destructive, fontSize: 13 }}>{actionError}</Text>}

          {searchOpen && (
            <View style={{ gap: 8 }}>
              <View style={[styles.searchRow]}>
                <TextInput ref={searchRef} value={query} onChangeText={setQuery} onSubmitEditing={search}
                  placeholder="Search the catalogue (name, set, character, PHUK id), or paste a Pin & Pop link" placeholderTextColor={colors.homeMuted}
                  style={[styles.input, { flex: 1, borderColor: colors.homeLine, color: colors.homeInk }]} />
                <Btn icon="search" label="Go" onPress={search} disabled={searching} />
              </View>
              {searching && <ActivityIndicator color={colors.homeCoral} />}
              {searchResults?.pinAndPopLink && (
                <View style={[styles.notice, { borderColor: colors.homeLine }]}>
                  <Text style={[styles.meta, { color: colors.homeInk, flexShrink: 1 }]}>
                    {searchResults.pinAndPopLink.found
                      ? `Pin & Pop #${searchResults.pinAndPopLink.id} is this catalogue pin. Check it, then use it.`
                      : `Pin & Pop #${searchResults.pinAndPopLink.id} isn't linked to any catalogue pin yet, so this pin is probably missing from the catalogue. Skip the photo (or flag it) for now.`}
                  </Text>
                  <LinkText url={searchResults.pinAndPopLink.pageUrl} label="Open on Pin & Pop" />
                </View>
              )}
              {searchResults && (searchResults.results.length === 0 ? (
                searchResults.pinAndPopLink ? null : <Text style={[styles.meta, { color: colors.homeMuted }]}>No pins found.</Text>
              ) : searchResults.results.map((c) => {
                const ref = refFor(c, searchResults.pinAndPop);
                return (
                  <View key={c.pinhuntId} style={[styles.searchResult, { borderColor: colors.homeLine }]}>
                    <View style={[styles.altImg, { backgroundColor: colors.homeAqua }]}>
                      {ref.uri ? <Image source={{ uri: ref.uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>{c.title}</Text>
                      <Text style={[styles.meta, { color: colors.homeMuted }]}>{c.pinhuntId} · {c.collection}{pinFacts(c) ? ` · ${pinFacts(c)}` : ''}</Text>
                      {searchResults.pinAndPop[c.pinhuntId]?.pageUrl ? <LinkText url={searchResults.pinAndPop[c.pinhuntId].pageUrl!} label="View on Pin & Pop" /> : null}
                    </View>
                    <Btn label="Use this pin" onPress={() => confirm(c, 'manual_search')} disabled={busy} />
                  </View>
                );
              }))}
              <WhichPin key={detail.item.id} itemId={detail.item.id} busy={busy} onUse={(c) => confirm(c, 'manual_search')} />
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const INFO_COLUMN = 300;

/**
 * Split a photo of several pins (services/bulkImages/split.ts): find the pins
 * (one AI call), untick any box that isn't a whole pin, then one new photo per
 * pin goes to matching. The original is skipped.
 */
function SplitPanel({ itemId, photoUrl, onCancel, onDone }: {
  itemId: string; photoUrl: string | null; onCancel: () => void; onDone: (n: number) => void;
}) {
  const colors = useColors();
  const api = useApi();
  const { width: winW } = useWindowDimensions();
  const [preview, setPreview] = useState<SplitPreview | null>(null);
  const [keep, setKeep] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<SplitPreview>(`/admin/bulk-images/items/${itemId}/split/preview`, { method: 'POST', body: {} })
      .then((p) => { if (live) { setPreview(p); setKeep(p.boxes.map(() => true)); } })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not find the pins.'))
      .finally(() => live && setBusy(false));
    return () => { live = false; };
  }, [api, itemId]);

  const chosen = preview ? preview.boxes.filter((_, i) => keep[i]) : [];
  const split = async () => {
    if (chosen.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/bulk-images/items/${itemId}/split`, { method: 'POST', body: { boxes: chosen.map((b) => b.box) } });
      onDone(chosen.length);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not split the photo.');
      setBusy(false);
    }
  };

  // The photo at its own shape, at most 560 × 420, with the boxes drawn on it.
  const maxW = Math.min(560, winW - 80), maxH = 420;
  const scale = preview ? Math.min(maxW / preview.width, maxH / preview.height, 1e9) : 1;
  const w = preview ? Math.round(preview.width * scale) : maxW;
  const h = preview ? Math.round(preview.height * scale) : Math.round(maxW * 0.75);
  const toggle = (i: number) => setKeep((k) => k.map((v, j) => (j === i ? !v : v)));

  return (
    <View style={{ gap: 8 }}>
      <Text style={[styles.h3, { color: colors.homeInk }]}>Split into single pins</Text>
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        {busy && !preview ? 'Finding the pins… (one AI call)'
          : preview ? `Found ${preview.boxes.length} pins${preview.truncated ? ' (the first 12)' : ''}. Untick any box that isn't one whole pin, such as a backing card or a pin cut off at the edge.` : ''}
      </Text>
      <View style={[styles.photoBox, { width: w, height: h, backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
        {photoUrl ? <Image source={{ uri: photoUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
        {preview?.boxes.map((b, i) => (
          <Pressable key={i} onPress={() => toggle(i)} accessibilityLabel={`Pin ${i + 1}${keep[i] ? '' : ' (left out)'}`}
            style={[styles.splitBox, {
              left: b.box.x * w, top: b.box.y * h, width: b.box.w * w, height: b.box.h * h,
              borderColor: keep[i] ? colors.homeCoral : colors.homeMuted, borderStyle: keep[i] ? 'solid' : 'dashed',
            }]}>
            <View style={[styles.splitTag, { backgroundColor: keep[i] ? colors.homeCoral : colors.homeMuted }]}>
              <Text style={styles.splitTagText}>{i + 1}</Text>
            </View>
          </Pressable>
        ))}
      </View>
      {preview && (
        <View style={styles.rowWrap}>
          {preview.boxes.map((b, i) => (
            <Pressable key={i} onPress={() => toggle(i)} accessibilityRole="checkbox" accessibilityState={{ checked: keep[i] }}
              style={[styles.stageChip, { borderColor: keep[i] ? colors.homeCoral : colors.homeLine }]}>
              <Feather name={keep[i] ? 'check-square' : 'square'} size={13} color={keep[i] ? colors.homeCoral : colors.homeMuted} />
              <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={1}>{i + 1}{b.label ? ` · ${b.label}` : ''}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
      <View style={styles.rowWrap}>
        {preview && (
          <Btn kind="primary" icon="scissors" label={chosen.length < 2 ? 'Tick at least 2 pins' : `Split into ${chosen.length} pins`} onPress={split} disabled={busy || chosen.length < 2} />
        )}
        <Btn label="Cancel" onPress={onCancel} disabled={busy && !!preview} />
      </View>
    </View>
  );
}


/** One picture at a fixed size (the two sides of the comparison match). */
function SidePhoto({ uri, label, caption, size }: { uri?: string | null; label: string; caption?: string; size: number }) {
  const colors = useColors();
  return (
    <View style={{ gap: 3, width: size }}>
      <Text style={[styles.photoLabel, { color: colors.homeInk }]}>{label}</Text>
      <View style={[styles.photoBox, { width: size, height: size, backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
        {uri ? <Image source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : (
          <View style={styles.center}><Feather name="image" size={20} color={colors.homeMuted} /></View>
        )}
      </View>
      {caption ? <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]} numberOfLines={1}>{caption}</Text> : null}
    </View>
  );
}

/** The seller's listing in one line: title, LE, year, park, and the eBay link. */
function ListingLine({ listing }: { listing: ListingInfo }) {
  const colors = useColors();
  const r = listing.read;
  const facts = [r.editionSize ? `LE ${r.editionSize}` : r.editionType, r.year, r.location].filter(Boolean).join(' · ');
  return (
    <View style={[styles.rowWrap, { gap: 6 }]}>
      <Feather name="tag" size={13} color={colors.homeMuted} />
      <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold', flexShrink: 1 }]} numberOfLines={1}>
        {listing.title ?? listing.externalId}
      </Text>
      {facts ? <Text style={[styles.meta, { color: colors.homeMuted }]}>{facts}</Text> : null}
      {listing.url ? <LinkText url={listing.url} label={listing.source === 'seller_upload' ? 'Source' : 'eBay'} /> : null}
    </View>
  );
}

/**
 * Confirm the confident suggestions together: each photo beside its match,
 * all ticked; untick any that look wrong, then confirm. Unticked ones stay
 * in the one-by-one review. Photos of several pins are never confirmed here.
 */
function ConfidentGrid({ batchId, items, onClose, onDone }: {
  batchId: string; items: ListItem[]; onClose: () => void; onDone: (confirmedIds: string[]) => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(items.map((i) => i.id)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const ids = [...ticked];
      await api(`/admin/bulk-images/batches/${batchId}/confirm-confident`, { method: 'POST', body: { itemIds: ids } });
      onDone(ids);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not confirm.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[styles.card, { borderColor: colors.homeCoral, backgroundColor: colors.homeSurface }]}>
      <Text style={[styles.h3, { color: colors.homeInk }]}>Confident matches ({items.length})</Text>
      <Text style={[styles.meta, { color: colors.homeMuted }]}>Each was checked against its reference picture. Untick any that look wrong — they stay for one-by-one review.</Text>
      <View style={styles.pickGrid}>
        {items.map((i) => {
          const on = ticked.has(i.id);
          return (
            <Pressable key={i.id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={i.topCandidate?.title ?? i.id}
              onPress={() => setTicked((t) => { const n = new Set(t); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n; })}
              style={[styles.pairTile, { borderColor: on ? colors.owned : colors.homeLine, opacity: on ? 1 : 0.55 }]}>
              <View style={{ flexDirection: 'row', gap: 4 }}>
                <View style={[styles.pairImg, { backgroundColor: colors.homeAqua }]}>
                  {i.originalUrl ? <Image source={{ uri: i.originalUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                </View>
                <View style={[styles.pairImg, { backgroundColor: colors.homeAqua }]}>
                  {i.topCandidate?.imageUrl ? <Image source={{ uri: i.topCandidate.imageUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                </View>
              </View>
              <View style={{ flexDirection: 'row', gap: 4, alignItems: 'center' }}>
                <Feather name={on ? 'check-square' : 'square'} size={13} color={on ? colors.owned : colors.homeMuted} />
                <Text style={[styles.meta, { color: colors.homeInk, fontSize: 11, flex: 1 }]} numberOfLines={2}>{i.topCandidate?.title ?? '—'}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.rowWrap}>
        <Btn kind="primary" icon="check" label={`Confirm ${ticked.size}`} onPress={go} disabled={busy || ticked.size === 0} />
        <Btn label="Cancel" onPress={onClose} disabled={busy} />
      </View>
      {err && <Text style={{ color: colors.destructive, fontSize: 13 }}>{err}</Text>}
    </View>
  );
}

// ── Which pin is it? ─────────────────────────────────────────────────────────

interface PickList { results: Candidate[]; pinAndPop: Record<string, PinAndPopRef>; total?: number; more?: boolean }
interface Picks { sets: string[]; lookalikes: Candidate[]; pinAndPop: Record<string, PinAndPopRef>; pictureIndex: boolean }

/** The picture to show for a pin: its catalogue photo, else the admin-only Pin & Pop reference. */
export function pickPicture(c: Candidate, refs: Record<string, PinAndPopRef>): string | null {
  return c.imageUrl ?? refs[c.pinhuntId]?.imageUrl ?? null;
}

/**
 * Correcting a match by picture: the pins that look most like the photo
 * (picture index) and the batch's sets to browse as picture grids. Tap a
 * picture to select it, then "Use this pin". Loaded on request (one picture
 * search ≈ $0.0001).
 */
function WhichPin({ itemId, busy, onUse }: { itemId: string; busy: boolean; onUse: (c: Candidate) => void }) {
  const colors = useColors();
  const api = useApi();
  const [picks, setPicks] = useState<Picks | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [set, setSet] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [browse, setBrowse] = useState<PickList | null>(null);
  const [chosen, setChosen] = useState<Candidate | null>(null);

  const open = async () => {
    setLoading(true);
    setError(null);
    try {
      setPicks(await api<Picks>(`/admin/bulk-images/items/${itemId}/picks`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load look-alikes.');
    } finally {
      setLoading(false);
    }
  };
  const load = async (name: string, q: string, offset = 0) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api<PickList>(`/admin/bulk-images/search?set=${encodeURIComponent(name)}&q=${encodeURIComponent(q.trim())}&offset=${offset}`);
      setBrowse((prev) => (offset > 0 && prev
        ? { ...page, results: [...prev.results, ...page.results], pinAndPop: { ...prev.pinAndPop, ...page.pinAndPop } }
        : page));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the set.');
    } finally {
      setLoading(false);
    }
  };
  const pickSet = (name: string) => {
    setChosen(null);
    if (set === name) { setSet(null); setBrowse(null); return; }
    setSet(name);
    setFilter('');
    void load(name, '');
  };

  const grid = (pins: Candidate[], refs: Record<string, PinAndPopRef>) => (
    <View style={styles.pickGrid}>
      {pins.map((c) => {
        const uri = pickPicture(c, refs);
        const on = chosen?.pinhuntId === c.pinhuntId;
        return (
          <Pressable key={c.pinhuntId} onPress={() => setChosen(on ? null : c)} accessibilityLabel={`Choose ${c.title}`}
            style={[styles.pickTile, { borderColor: on ? colors.homeCoral : colors.homeLine, borderWidth: on ? 3 : 1 }]}>
            <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
              {uri ? <Image source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
            </View>
            <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={2}>{c.title}</Text>
            <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]} numberOfLines={1}>{c.pinhuntId}</Text>
            {pinFacts(c) ? <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]} numberOfLines={1}>{pinFacts(c)}</Text> : null}
            {on && refs[c.pinhuntId]?.pageUrl ? <LinkText url={refs[c.pinhuntId].pageUrl!} label="Pin & Pop" /> : null}
          </Pressable>
        );
      })}
    </View>
  );

  if (!picks) {
    return (
      <View style={styles.rowWrap}>
        <Btn icon="grid" label={loading ? 'Loading…' : 'Which pin is it? Look-alikes & sets'} onPress={open} disabled={loading} />
        {error ? <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text> : null}
      </View>
    );
  }
  return (
    <View style={{ gap: 10 }}>
      <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Which pin is it?</Text>
      {chosen ? (
        <View style={styles.rowWrap}>
          <Btn kind="primary" icon="check" label={`Use ${chosen.title}`} onPress={() => onUse(chosen)} disabled={busy} />
          <Text style={[styles.meta, { color: colors.homeMuted }]}>{chosen.pinhuntId} · {chosen.collection}</Text>
        </View>
      ) : (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>Tap a picture to choose it.</Text>
      )}

      {picks.lookalikes.length ? (
        <>
          <Text style={[styles.meta, { color: colors.homeInk }]}>Looks like your pin</Text>
          {grid(picks.lookalikes, picks.pinAndPop)}
        </>
      ) : (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>
          {picks.pictureIndex ? 'No look-alikes found for this photo.' : 'Look-alikes appear once the picture index is switched on.'}
        </Text>
      )}

      {picks.sets.length ? (
        <>
          <Text style={[styles.meta, { color: colors.homeInk }]}>Browse a set</Text>
          <View style={styles.rowWrap}>
            {picks.sets.map((name) => (
              <Pressable key={name} onPress={() => pickSet(name)}
                style={[styles.chip, { borderColor: colors.homeCoral, backgroundColor: set === name ? colors.homeCoral : 'transparent' }]}>
                <Text style={[styles.meta, { color: set === name ? colors.homeHeroText : colors.homeInk }]}>{name}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
      {set ? (
        <>
          <View style={styles.searchRow}>
            <TextInput value={filter} onChangeText={setFilter} onSubmitEditing={() => load(set, filter)}
              placeholder={`Narrow ${set} (e.g. a character)`} placeholderTextColor={colors.homeMuted}
              style={[styles.input, { flex: 1, borderColor: colors.homeLine, color: colors.homeInk }]} />
            <Btn icon="search" label="Narrow" onPress={() => load(set, filter)} disabled={loading} />
          </View>
          {browse ? (
            browse.results.length ? (
              <>
                {grid(browse.results, browse.pinAndPop)}
                <Text style={[styles.meta, { color: colors.homeMuted }]}>{browse.results.length} of {browse.total ?? browse.results.length}</Text>
                {browse.more ? <Btn label={loading ? 'Loading…' : 'Show more'} onPress={() => load(set, filter, browse.results.length)} disabled={loading} /> : null}
              </>
            ) : <Text style={[styles.meta, { color: colors.homeMuted }]}>No pins in {set}{filter.trim() ? ` matching "${filter.trim()}"` : ''}.</Text>
          ) : null}
        </>
      ) : null}
      {loading ? <ActivityIndicator color={colors.homeCoral} /> : null}
      {error ? <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text> : null}
    </View>
  );
}

// ── Publish ──────────────────────────────────────────────────────────────────

function PublishPanel({ batchId, items, canPublish, services, publishing, patchItem, reload }: {
  batchId: string; items: ListItem[]; canPublish: boolean; services: Services; publishing: PublishProgress | null;
  patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [replace, setReplace] = useState<Record<string, string>>({}); // item id → existing image URL
  const [bulk, setBulk] = useState<'idle' | 'confirming' | 'starting'>('idle');
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [cropping, setCropping] = useState<ListItem | null>(null);

  const ready = items.filter((i) => i.status === 'cleaned');
  const waiting = items.length - ready.length;
  const testMode = !!services.pixianTestMode;
  const runningAll = !!publishing?.running;

  const publish = useCallback(async (item: ListItem, replaceExisting = false) => {
    setBusyId(item.id);
    setErrors((e) => ({ ...e, [item.id]: '' }));
    try {
      await api(`/admin/bulk-images/items/${item.id}/publish`, { method: 'POST', body: { replaceExisting } });
      patchItem(item.id, { status: 'published' });
      setReplace((r) => { const { [item.id]: _, ...rest } = r; return rest; });
    } catch (e) {
      const err = e as Error & { data?: { code?: string; existingImageUrl?: string } };
      if (err.data?.code === 'has_image' && err.data.existingImageUrl) {
        setReplace((r) => ({ ...r, [item.id]: err.data!.existingImageUrl! }));
      } else {
        setErrors((x) => ({ ...x, [item.id]: err.message }));
      }
    } finally {
      setBusyId(null);
    }
  }, [api, patchItem]);

  const simple = useCallback(async (item: ListItem, path: 'reclean' | 'reopen', patch: Partial<ListItem>) => {
    setBusyId(item.id);
    try {
      await api(`/admin/bulk-images/items/${item.id}/${path}`, { method: 'POST', body: {} });
      patchItem(item.id, patch);
      reload();
    } catch (e) {
      setErrors((x) => ({ ...x, [item.id]: e instanceof Error ? e.message : 'Failed' }));
    } finally {
      setBusyId(null);
    }
  }, [api, patchItem, reload]);

  /** One request: the server publishes the batch one photo at a time and reports progress. */
  const publishAll = async () => {
    setBulk('starting');
    setBulkError(null);
    try {
      await api(`/admin/bulk-images/batches/${batchId}/publish-all`, { method: 'POST', body: { confirmTestMode: testMode } });
      reload();
    } catch (e) {
      setBulkError(e instanceof Error ? e.message : 'Could not start publishing.');
    } finally {
      setBulk('idle');
    }
  };

  return (
    <View style={{ gap: 10 }}>
      {!canPublish && <Notice text="This batch has no public display permission, so nothing in it can be published." />}
      {testMode && (
        <View style={[styles.notice, { borderColor: colors.destructive }]}>
          <Feather name="alert-triangle" size={14} color={colors.destructive} />
          <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
            Pixian is in test mode: these clean-ups carry Pixian's watermark. Publish them only on staging — test-mode images must never reach production.
          </Text>
        </View>
      )}
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        Pixian: {services.pixian ? (testMode ? 'test mode (free, watermarked)' : 'live (paid)') : 'not configured'}
        {waiting > 0 ? ` · ${waiting} confirmed photo${waiting === 1 ? '' : 's'} still being cleaned…` : ''}
      </Text>

      {publishing && (publishing.running || publishing.finishedAt) && (
        <View style={[styles.notice, { borderColor: colors.homeLine }]}>
          {publishing.running ? <ActivityIndicator size="small" color={colors.homeCoral} /> : <Feather name="check-circle" size={14} color={colors.owned} />}
          <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
            {publishing.running ? 'Publishing on the server: ' : 'Last Publish all: '}
            {publishing.published} of {publishing.total} published
            {publishing.needsReplaceDecision ? ` · ${publishing.needsReplaceDecision} pin${publishing.needsReplaceDecision === 1 ? ' has' : 's have'} a photo already (decide below)` : ''}
            {publishing.failed ? ` · ${publishing.failed} failed (see Problems)` : ''}
          </Text>
        </View>
      )}

      {ready.length === 0 ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>No cleaned photos waiting.</Text>
      ) : canPublish && (
        bulk === 'confirming' ? (
          <View style={[styles.notice, { borderColor: colors.homeCoral }]}>
            <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
              Publish all {ready.length} cleaned photos{testMode ? ' (test mode: watermarked, staging only)' : ''}? Pins that already have a photo are left for you to decide one by one.
            </Text>
            <Btn label="Cancel" onPress={() => setBulk('idle')} />
            <Btn kind="primary" label="Publish all" onPress={publishAll} />
          </View>
        ) : (
          <Btn kind="primary" icon="upload" label={runningAll ? 'Publishing on the server…' : `Publish all ${ready.length}`}
            onPress={() => setBulk('confirming')} disabled={runningAll || bulk === 'starting'} />
        )
      )}
      {bulkError && <Text style={{ color: colors.destructive, fontSize: 13 }}>{bulkError}</Text>}

      <View style={styles.pickGrid}>
        {ready.map((item) => (
          <View key={item.id} style={[styles.publishTile, { backgroundColor: colors.homeSurface, borderColor: replace[item.id] ? colors.wanted : colors.homeLine }]}>
            <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
              {item.cleanedUrl ? <Image source={{ uri: item.cleanedUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
            </View>
            <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 11 }]} numberOfLines={2}>
              {item.matchedTitle ?? item.matched_pinhunt_id}
            </Text>
            <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]} numberOfLines={1}>{item.matched_pinhunt_id}</Text>
            {replace[item.id] ? (
              <View style={{ gap: 4 }}>
                <Text style={[styles.meta, { color: colors.wanted, fontSize: 11 }]}>Has a photo already:</Text>
                <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
                  <Image source={{ uri: replace[item.id] }} style={{ width: '100%', height: '100%' }} resizeMode="contain" />
                </View>
                <Btn label="Keep" onPress={() => setReplace((r) => { const { [item.id]: _, ...rest } = r; return rest; })} />
                <Btn kind="danger" label="Replace" onPress={() => publish(item, true)} disabled={busyId === item.id} />
              </View>
            ) : (
              <View style={styles.tileActions}>
                <IconBtn icon="check" label="Publish" onPress={() => publish(item)} disabled={!canPublish || busyId === item.id || runningAll} primary />
                <IconBtn icon="crop" label="Crop & clean" onPress={() => setCropping(item)} disabled={busyId === item.id} />
                <IconBtn icon="edit-2" label="Change match" onPress={() => simple(item, 'reopen', { status: 'suggested' })} disabled={busyId === item.id} />
              </View>
            )}
            {errors[item.id] ? <Text style={{ color: colors.destructive, fontSize: 11 }}>{errors[item.id]}</Text> : null}
          </View>
        ))}
      </View>
      {cropping && (
        <CropModal item={cropping} onClose={() => setCropping(null)}
          onDone={() => { patchItem(cropping.id, { status: 'confirmed' }); setCropping(null); reload(); }} />
      )}
    </View>
  );
}

/** A small icon button with an accessible name (tight tiles). */
function IconBtn({ icon, label, onPress, disabled, primary }: {
  icon: React.ComponentProps<typeof Feather>['name']; label: string; onPress: () => void; disabled?: boolean; primary?: boolean;
}) {
  const colors = useColors();
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}
      style={[styles.iconBtn, { backgroundColor: primary ? colors.homeCoral : 'transparent', borderColor: primary ? colors.homeCoral : colors.homeLine, opacity: disabled ? 0.5 : 1 }]}>
      <Feather name={icon} size={14} color={primary ? colors.homeHeroText : colors.homeInk} />
    </TouchableOpacity>
  );
}

// ── Crop ─────────────────────────────────────────────────────────────────────

/**
 * Drag a box around the pin. Only that part of the photo is sent to Pixian,
 * so neighbouring pins on a board aren't kept in the cleaned result.
 */
function CropModal({ item, onClose, onDone }: { item: ListItem; onClose: () => void; onDone: () => void }) {
  const colors = useColors();
  const api = useApi();
  const win = useWindowDimensions();
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [end, setEnd] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!item.originalUrl) return;
    Image.getSize(item.originalUrl, (w, h) => setNatural({ w, h }), () => setError('Could not load the photo.'));
  }, [item.originalUrl]);

  // Show the photo at its own aspect ratio, so touch positions map straight to fractions.
  const maxW = Math.min(win.width - 48, 640);
  const maxH = win.height * 0.6;
  const scale = natural ? Math.min(maxW / natural.w, maxH / natural.h) : 1;
  const dispW = natural ? natural.w * scale : maxW;
  const dispH = natural ? natural.h * scale : maxW;

  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  const point = (e: GestureResponderEvent) => ({
    x: clamp(e.nativeEvent.locationX, dispW),
    y: clamp(e.nativeEvent.locationY, dispH),
  });
  const rect = start && end ? {
    left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y),
  } : null;
  const bigEnough = !!rect && rect.width >= dispW * 0.1 && rect.height >= dispH * 0.1;

  const submit = async () => {
    if (!rect || !bigEnough) return;
    setBusy(true);
    setError(null);
    try {
      const box = [rect.left / dispW, rect.top / dispH, (rect.left + rect.width) / dispW, (rect.top + rect.height) / dispH];
      await api(`/admin/bulk-images/items/${item.id}/crop`, { method: 'POST', body: { box } });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not crop the photo.');
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.cropBackdrop}>
        <View style={[styles.cropSheet, { backgroundColor: colors.homeSurface }]}>
          <Text style={[styles.h3, { color: colors.homeInk }]}>Crop to the pin</Text>
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            Drag a box around just this pin — leave out neighbouring pins and the board. Only the box is sent to Pixian.
          </Text>
          <View style={{ width: dispW, height: dispH, alignSelf: 'center', backgroundColor: colors.homeAqua }}>
            {item.originalUrl && natural ? (
              <Image source={{ uri: item.originalUrl }} style={{ width: dispW, height: dispH }} />
            ) : <ActivityIndicator style={{ marginTop: 40 }} color={colors.homeCoral} />}
            {rect && (
              <View pointerEvents="none"
                style={[styles.cropRect, { left: rect.left, top: rect.top, width: rect.width, height: rect.height, borderColor: colors.homeCoral }]} />
            )}
            {/* Transparent layer on top catches the drag (a browser would otherwise drag the <img> itself). */}
            <View
              testID="crop-surface"
              style={[StyleSheet.absoluteFill, Platform.OS === 'web' ? ({ cursor: 'crosshair', userSelect: 'none' } as object) : null]}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderGrant={(e) => { const p = point(e); setStart(p); setEnd(p); }}
              onResponderMove={(e) => setEnd(point(e))}
            />
          </View>
          {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
          <Text style={[styles.meta, { color: colors.homeMuted }]}>Pixian calls used: {item.pixian_calls}</Text>
          <View style={styles.rowWrap}>
            <Btn label="Cancel" onPress={onClose} disabled={busy} />
            <Btn kind="primary" icon="crop" label={busy ? 'Cropping…' : 'Crop & clean'} onPress={submit} disabled={busy || !bigEnough} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ── Problems ─────────────────────────────────────────────────────────────────

/** Why a photo is in Problems, grouped so temporary trouble can be retried in one go. */
export function problemReason(item: Pick<ListItem, 'status' | 'failed_stage' | 'error' | 'splitPins'>): { key: string; label: string; temporary: boolean } {
  if (item.status === 'skipped' && item.splitPins) return { key: 'split', label: 'Split into single pins', temporary: false };
  if (item.status === 'skipped') return { key: 'skipped', label: 'Skipped', temporary: false };
  const e = item.error ?? '';
  if (/too many connections|temporary error|timed? ?out|timeout|fetch failed|ECONNRESET|socket hang|502|503|504|bad gateway|service unavailable/i.test(e)) {
    return { key: 'temporary', label: 'Temporary database or storage error', temporary: true };
  }
  if (/picture check couldn't run/i.test(e)) return { key: 'picture', label: "Picture check couldn't run", temporary: true };
  if (item.failed_stage === 'clean') return { key: 'clean', label: 'Pixian clean-up failed', temporary: false };
  if (item.failed_stage === 'publish') return { key: 'publish', label: 'Publishing failed', temporary: false };
  return { key: 'match', label: 'Matching failed', temporary: false };
}

function ProblemsPanel({ batchId, items, reload }: { batchId: string; items: ListItem[]; reload: () => void }) {
  const colors = useColors();
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [cropping, setCropping] = useState<ListItem | null>(null);
  const inProblems = items.filter((i) => i.status === 'failed' || i.status === 'skipped');
  const failed = inProblems.filter((i) => i.status === 'failed');
  const groups = useMemo(() => {
    const m = new Map<string, { label: string; temporary: boolean; items: ListItem[] }>();
    for (const i of inProblems) {
      const r = problemReason(i);
      if (!m.has(r.key)) m.set(r.key, { label: r.label, temporary: r.temporary, items: [] });
      m.get(r.key)!.items.push(i);
    }
    // Temporary trouble first: it's the one-click fix.
    return [...m.entries()].sort(([, a], [, b]) => Number(b.temporary) - Number(a.temporary));
  }, [inProblems]);

  const run = async (path: string) => {
    setBusy(true);
    try { await api(path, { method: 'POST', body: {} }); } catch { /* shown on reload */ }
    setBusy(false);
    reload();
  };
  /** Retry one group, one photo at a time (no burst of requests). */
  const retryGroup = async (group: ListItem[]) => {
    setBusy(true);
    for (const i of group) {
      try { await api(`/admin/bulk-images/items/${i.id}/retry`, { method: 'POST', body: {} }); } catch { /* left in Problems */ }
    }
    setBusy(false);
    reload();
  };

  return (
    <View style={{ gap: 10 }}>
      {failed.length > 0 && (
        <Btn kind="primary" icon="refresh-cw" label={`Retry all ${failed.length} failed`} disabled={busy}
          onPress={() => run(`/admin/bulk-images/batches/${batchId}/retry-failed`)} />
      )}
      {inProblems.length === 0 && <Text style={[styles.meta, { color: colors.homeMuted }]}>No problems.</Text>}
      {groups.map(([key, g]) => (
        <View key={key} style={{ gap: 6 }}>
          <View style={styles.rowWrap}>
            <Text style={[styles.photoLabel, { color: colors.homeInk }]}>{g.label} ({g.items.length})</Text>
            {g.temporary && key !== 'skipped' && (
              <Btn icon="refresh-cw" label={`Retry these ${g.items.length}`} disabled={busy} onPress={() => retryGroup(g.items)} />
            )}
          </View>
          {g.items.map((item) => (
            <View key={item.id} style={[styles.problem, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
              <View style={[styles.altImg, { backgroundColor: colors.homeAqua }]}>
                {item.originalUrl ? <Image source={{ uri: item.originalUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]} numberOfLines={1}>
                  {item.original_filename ?? item.id}
                </Text>
                {item.status === 'failed' && (
                  <Text style={[styles.meta, { color: colors.destructive }]} numberOfLines={2}>{item.error ?? 'unknown error'}</Text>
                )}
              </View>
              {item.status === 'failed' && item.failed_stage === 'clean' && (
                <Btn icon="crop" label="Crop & clean" disabled={busy} onPress={() => setCropping(item)} />
              )}
              {item.status === 'failed'
                ? <Btn icon="refresh-cw" label="Retry" disabled={busy} onPress={() => run(`/admin/bulk-images/items/${item.id}/retry`)} />
                : item.splitPins
                  ? <Text style={[styles.meta, { color: colors.homeMuted }]}>Split into {item.splitPins} pins</Text>
                  : <Btn icon="rotate-ccw" label="Back to review" disabled={busy} onPress={() => run(`/admin/bulk-images/items/${item.id}/reopen`)} />}
            </View>
          ))}
        </View>
      ))}
      {cropping && <CropModal item={cropping} onClose={() => setCropping(null)} onDone={() => { setCropping(null); reload(); }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, gap: 14, paddingBottom: 48, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  splitBox: { position: 'absolute', borderWidth: 2, borderRadius: 4 },
  splitTag: { position: 'absolute', top: -1, left: -1, minWidth: 20, paddingHorizontal: 5, paddingVertical: 1, borderBottomRightRadius: 6 },
  splitTagText: { color: '#fff', fontSize: 12, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  h3: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stat: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 8, minWidth: 110 },
  statValue: { fontSize: 20, fontFamily: 'Inter_700Bold' },
  statLabel: { fontSize: 11, fontFamily: 'Inter_500Medium' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: radius.md, padding: 10, flexWrap: 'wrap' },
  drop: { borderWidth: 2, borderStyle: 'dashed', borderRadius: radius.lg, padding: 18, alignItems: 'center', gap: 8 },
  dropTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  tabs: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  tab: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
  badge: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  card: { borderWidth: 1, borderRadius: radius.lg, padding: 14, gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  compare: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  photoLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  photoBox: { aspectRatio: 1, borderWidth: 1, borderRadius: radius.md, overflow: 'hidden' },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  alt: { width: 120, borderWidth: 1, borderRadius: radius.md, padding: 6, gap: 4 },
  altImg: { width: 56, height: 56, borderRadius: radius.sm, overflow: 'hidden' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, fontFamily: 'Inter_400Regular' },
  searchRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  searchResult: { flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: 1, paddingTop: 8 },
  pickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pickTile: { width: 116, borderRadius: radius.sm, padding: 6, gap: 4 },
  pickImg: { width: '100%', aspectRatio: 1, borderRadius: radius.sm, overflow: 'hidden' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  gridCard: { width: 300, maxWidth: '100%' },
  cropBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  cropSheet: { borderRadius: radius.lg, padding: 16, gap: 10, maxWidth: 680, width: '100%' },
  cropRect: { position: 'absolute', borderWidth: 2, backgroundColor: 'rgba(255,255,255,0.15)' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 10 },
  stageTrack: { flexDirection: 'row', height: 8, borderRadius: 999, overflow: 'hidden' },
  stageChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  stageDot: { width: 8, height: 8, borderRadius: 4 },
  thumb: { width: 104, borderWidth: 1, borderRadius: radius.md, padding: 5, gap: 2 },
  thumbImg: { width: '100%', height: 64, borderRadius: radius.sm, overflow: 'hidden' },
  pairTile: { width: 170, borderWidth: 2, borderRadius: radius.md, padding: 6, gap: 4 },
  pairImg: { width: 76, height: 76, borderRadius: radius.sm, overflow: 'hidden' },
  publishTile: { width: 132, borderWidth: 1, borderRadius: radius.md, padding: 6, gap: 3 },
  tileActions: { flexDirection: 'row', gap: 4 },
  iconBtn: { borderWidth: 1, borderRadius: 8, padding: 7 },
});
