/**
 * Admin Bulk Image Matcher — one batch (App Creator only, staging first).
 *
 *   Header     "N of M done", a strip while photos are still being matched,
 *              and one switch: Check / Problems / All (#1055).
 *   Check      (default) one card per matched photo, seller photo beside the
 *              catalogue pin, with plain reasons (picture, listing) instead
 *              of percentages. Tap to tick, "Yes to N ticked"; the next two
 *              suggestions sit under each card; Find pin opens the set and
 *              search. Most Yeses are sent at once, and Undo takes them
 *              back on the server for 6 s (POST …/unconfirm, #1067). Drafts'
 *              "Yes, this" (it deletes the draft pin) and "Yes to all N"
 *              against an older server without eligibleIds are held for the
 *              6 s instead, then sent (keepalive if the page closes).
 *              Sure matches the listing agrees with: "Yes to all N".
 *              components/admin/BulkCheckPanel.tsx and friends.
 *              One at a time (from the header): each photo beside its best
 *              catalogue match. Enter says yes, 1–5 picks another candidate,
 *              N moves on, S skips, F flags, / searches.
 *   Problems   photos with no match (draft pins from the seller's listing,
 *              Find pin, create a new pin), failed steps (retry only that
 *              step), too-small and skipped photos.
 *   All        every photo with where it is; Matching shows the queue,
 *              Cleaning and Ready to publish open the publish grid (approve,
 *              re-match, or crop to the pin and clean again).
 *
 * Photos already published across all batches: ./published.tsx.
 *
 * Everything lives on the server, so closing the page loses nothing:
 * opening the batch again resumes matching and clean-up.
 *
 * Pin & Pop images appear only here, as admin-only matching references
 * (migration 042) — they are never published or shown to collectors.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity,
  useWindowDimensions, View,
} from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { isSafeListingUrl } from '@/utils/safeListingUrl';
import { CropModal } from '@/components/admin/BulkCropModal';
import { BulkBatchHeader } from '@/components/admin/BulkBatchHeader';
import { BulkCheckPanel } from '@/components/admin/BulkCheckPanel';
import { BulkFindPinSheet, type FindPinTarget } from '@/components/admin/BulkFindPinSheet';
import { BulkUndoBar } from '@/components/admin/BulkUndoBar';
import {
  CHECK_STATUSES, openLink, pickPicture, pinFacts, stopMatchingNote, unconfirmPhotos, useApi, useUndoableAction, viewCounts,
  type Band, type BatchView, type Candidate, type ItemDetail, type ListingInfo, type ListItem, type PickList,
  type Picks, type PinAndPopRef, type SearchResults, type Status, type UndoState,
} from '@/components/admin/bulkMatcher';
import {
  filesToUploads, pickPhotos, uploadAll, type PendingUpload, type UploadOutcome,
} from '@/utils/bulkImageUpload';

export { pickPicture };

// ── Types (shapes from routes/bulk-images.ts) ────────────────────────────────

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
interface Services { matching: boolean; pixian: boolean; pixianTestMode?: boolean; bulkAutomationPaused?: boolean }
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
/** Faster while photos are waiting to be matched, so results show up soon after they land. */
export const MATCH_POLL_MS = 4_000;
/** A photo takes roughly this long to match (production, Dec 2026: ~22 s median). */
export const TYPICAL_MATCH_S = 22;

/**
 * The Matching view: photos being matched now (oldest first, with seconds
 * so far) and those still queued, plus a rough time left.
 */
export function matchingView<T extends Pick<ListItem, 'id' | 'status' | 'matching_started_at'>>(items: T[], nowMs: number) {
  const now = items.filter((i) => i.status === 'matching').map((i) => {
    const t = i.matching_started_at ? Date.parse(i.matching_started_at) : NaN;
    return { item: i, seconds: Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 1000)) : null };
  }).sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0));
  const queued = items.filter((i) => i.status === 'uploaded');
  const slots = Math.max(1, now.length);
  const left = now.length + queued.length;
  const etaSeconds = left === 0 ? 0 : Math.ceil(left / slots) * TYPICAL_MATCH_S;
  return { now, queued, etaSeconds };
}

export function roughDuration(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const m = Math.round(seconds / 60);
  return m < 60 ? `about ${m} min` : `about ${Math.floor(m / 60)} h ${m % 60} min`;
}

/** A batch filled by the authorised-seller script (scripts/seller-images.mjs queue), not by uploads here. */
export function isSellerBatch(batch: { permission_notes?: string | null }): boolean {
  return /^Authorised seller\b/.test(batch.permission_notes ?? '');
}

/** What changing means for the page: counts, or the state of a background run. */
function summaryKey(d: Pick<SummaryData, 'summary' | 'running' | 'accuracyRunning' | 'publishing'>): string {
  return JSON.stringify([d.summary.counts, d.running, !!d.accuracyRunning, d.publishing?.running ?? false, d.publishing?.published ?? 0, d.publishing?.failed ?? 0]);
}
/** "Limited Edition 2000" / "LE" / "Limited Release" → the catalogue's edition values. */
export function editionFromListing(type: string | null, size: number | null): string | undefined {
  const t = (type ?? '').toLowerCase();
  if (/limited release/.test(t)) return 'limited_release';
  if (/limited edition|\ble\b/.test(t)) return 'limited_edition';
  if (/open/.test(t)) return 'open_edition';
  if (/mystery/.test(t)) return 'mystery';
  if (/hidden/.test(t)) return 'hidden_disney';
  return size ? 'limited_edition' : undefined;
}

/**
 * Route params for "Create new pin": the pin editor pre-filled from what was
 * read from the seller's listing. Saving there confirms this photo to the
 * new pin (bulkItemId).
 */
export function newPinParams(itemId: string, listing: ListingInfo | null | undefined): Record<string, string> {
  const p: Record<string, string> = { id: 'new', bulkItemId: itemId };
  if (!listing) return p;
  const r = listing.read;
  const set = (k: string, v: string | number | null | undefined) => { if (v != null && String(v).trim()) p[k] = String(v).trim(); };
  set('prefillTitle', r.pinName ?? listing.title);
  set('prefillCharacters', r.characters.join(', '));
  set('prefillYear', r.year);
  set('prefillEditionType', editionFromListing(r.editionType, r.editionSize));
  set('prefillEditionSize', r.editionSize);
  set('prefillOrigin', r.location);
  set('prefillSeries', r.series ?? r.set);
  set('prefillBrand', r.franchise);
  // Kept on the pin's external identifiers (not shown to collectors).
  set('prefillListingUrl', listing.url);
  return p;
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

const WORKING: Status[] = ['uploaded', 'matching', 'confirmed', 'cleaning'];

/** Where a photo is, as the All photos tab groups it. */
export type StageKey = 'matching' | 'review' | 'nomatch' | 'cleaning' | 'ready' | 'published' | 'problems';
export const STAGE_OF: Record<Status, StageKey> = {
  uploaded: 'matching', matching: 'matching',
  suggested: 'review', flagged: 'review',
  unmatched: 'nomatch',
  confirmed: 'cleaning', cleaning: 'cleaning',
  cleaned: 'ready',
  published: 'published',
  failed: 'problems', skipped: 'problems',
};
export const STAGE_LABEL: Record<StageKey, string> = {
  matching: 'Matching', review: 'To check', nomatch: 'No match', cleaning: 'Cleaning',
  ready: 'Ready to publish', published: 'Published', problems: 'Problems',
};
/** A finer label for one photo (e.g. Flagged, Skipped, Failed at clean-up). */
export function statusLabel(i: Pick<ListItem, 'status' | 'failed_stage'>): string {
  switch (i.status) {
    case 'uploaded': return 'Queued';
    case 'matching': return 'Matching';
    case 'suggested': return 'Matched · to check';
    case 'flagged': return 'Flagged';
    case 'unmatched': return 'No match';
    case 'confirmed': return 'Confirmed · waiting to clean';
    case 'cleaning': return 'Cleaning';
    case 'cleaned': return 'Ready to publish';
    case 'published': return 'Published';
    case 'skipped': return 'Skipped';
    case 'failed': return i.failed_stage ? `Failed at ${i.failed_stage === 'clean' ? 'clean-up' : i.failed_stage === 'publish' ? 'publishing' : 'matching'}` : 'Failed';
  }
}
export type AllFilter = StageKey | 'everything';

/** The All photos tab's list: one stage (or everything), narrowed by filename or matched pin. */
export function filterAll<T extends Pick<ListItem, 'status' | 'original_filename' | 'matchedTitle' | 'matched_pinhunt_id' | 'topCandidate'>>(
  items: T[], filter: AllFilter, query: string,
): T[] {
  const q = query.trim().toLowerCase();
  return items.filter((i) => (filter === 'everything' || STAGE_OF[i.status] === filter) && (!q || [
    i.original_filename, i.matchedTitle, i.matched_pinhunt_id, i.topCandidate?.title, i.topCandidate?.pinhuntId,
  ].some((v) => v?.toLowerCase().includes(q))));
}

// ── Screen ───────────────────────────────────────────────────────────────────

export default function BulkImageBatchScreen() {
  const colors = useColors();
  const { batchId } = useLocalSearchParams<{ batchId: string }>();
  const { session } = useAuth();
  const api = useApi();
  const router = useRouter();
  // Every Yes on this screen waits here for its Undo bar before it's sent.
  const undo = useUndoableAction();

  const [data, setData] = useState<BatchData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<BatchView>('check');
  const [mode, setMode] = useState<'cards' | 'one'>('cards');
  const [allFilter, setAllFilter] = useState<AllFilter>('everything');
  const [toolsOpen, setToolsOpen] = useState<boolean | null>(null);
  const lastKey = useRef('');
  const chooseView = useCallback((v: BatchView, filter?: AllFilter) => {
    setView(v);
    if (v === 'all') setAllFilter(filter ?? 'everything');
  }, []);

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

  // Coming back from "Create new pin" (or anywhere else): show the latest.
  useFocusEffect(useCallback(() => { if (lastKey.current) load(); }, [load]));

  // While something is working: a counts-only request every 10 s (4 s while
  // photos are being matched), and the full batch only when the counts
  // change, so new matches appear on Check by themselves. Nothing when idle.
  const working = !!data && (
    data.items.some((i) => WORKING.includes(i.status)) || data.running.match || data.running.clean
    || !!data.accuracyRunning || !!data.publishing?.running
  );
  const matchingNow = !!data && data.summary.awaitingMatching > 0;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(async () => {
      try {
        const sum = await api<SummaryData>(`/admin/bulk-images/batches/${batchId}/summary`);
        if (summaryKey(sum) !== lastKey.current) load();
      } catch { /* the next tick tries again */ }
    }, matchingNow ? MATCH_POLL_MS : POLL_MS);
    return () => clearInterval(t);
  }, [working, matchingNow, api, batchId, load]);

  /** Optimistic local change so review can move on without waiting. */
  const patchItem = useCallback((id: string, patch: Partial<ListItem>) => {
    setData((d) => d && { ...d, items: d.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
  }, []);
  const createPin = useCallback((itemId: string, listing: ListingInfo | null | undefined) => {
    router.push({ pathname: '/admin/pin/[id]' as never, params: newPinParams(itemId, listing) });
  }, [router]);
  const counts = useMemo(() => viewCounts(data?.items ?? [], undo.hidden), [data?.items, undo.hidden]);

  if (!data) {
    return (
      <View style={[styles.center, { backgroundColor: colors.homeBackground }]}>
        <Stack.Screen options={{ title: 'Batch' }} />
        {error ? <Text style={{ color: colors.destructive }}>{error}</Text> : <ActivityIndicator color={colors.homeCoral} />}
      </View>
    );
  }

  const s = data.summary;
  const seller = isSellerBatch(data.batch);
  const showTools = toolsOpen ?? !seller;
  const bulkPaused = !!data.services.bulkAutomationPaused;
  const cleanedNow = data.items.filter((i) => i.status === 'cleaned').length;
  const cleaningNow = data.items.filter((i) => i.status === 'confirmed' || i.status === 'cleaning').length;

  const header = (
    <View style={{ gap: 14 }}>
      <BulkBatchHeader
        done={counts.done}
        total={counts.all}
        matching={s.awaitingMatching}
        counts={counts}
        view={view}
        onView={chooseView}
        onMatching={() => chooseView('all', 'matching')}
        readyToPublish={cleanedNow}
        cleaning={cleaningNow}
        onPublish={() => chooseView('all', cleanedNow ? 'ready' : 'cleaning')}
        mode={mode}
        onMode={setMode}
        meta={`Supplied by ${data.batch.supplier_name}${data.batch.permission_public_display ? '' : ' · no public display permission — photos can\'t be published'}`}
      />
      {!data.services.matching && <Notice text="AI matching isn't configured on this server — photos will wait as uploaded." />}
      {!data.services.pixian && <Notice text="Pixian isn't configured on this server — confirmed photos will wait for clean-up." />}
      {data.paused.match && <Notice text={data.paused.match} />}
      {data.paused.clean && <Notice text={data.paused.clean} />}
      {bulkPaused && view === 'check' && (
        <Notice text="Yes to all sure matches and Publish all are paused while seller additions are reviewed. Tick photos and say Yes, and publish them one at a time." />
      )}
    </View>
  );

  const tools = (
    <View style={{ gap: 12 }}>
      <Pressable onPress={() => setToolsOpen(!showTools)} accessibilityRole="button" hitSlop={12}>
        <Text style={[styles.meta, { color: colors.homeCoralDeep }]}>{showTools ? 'Hide' : 'Show'} batch tools (sets, accuracy check{seller ? '' : ', upload'})</Text>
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
          {!seller && <UploadPanel batchId={data.batch.id} token={session?.access_token} onUploaded={load} onStart={() => chooseView('all', 'matching')} />}
        </View>
      )}
    </View>
  );

  const matchingPanel = (
    <MatchingPanel batchId={data.batch.id} items={data.items} running={data.running.match}
      paused={!!data.paused.match} configured={data.services.matching} reload={load} />
  );

  if (view === 'check' && mode === 'cards') {
    return (
      <>
        <Stack.Screen options={{ title: data.batch.title }} />
        <View style={{ flex: 1, backgroundColor: colors.homeBackground }}>
          <BulkCheckPanel
            batchId={data.batch.id}
            items={data.items}
            patchItem={patchItem}
            reload={load}
            undo={undo}
            header={header}
            footer={tools}
            emptyExtra={s.awaitingMatching > 0 ? matchingPanel : counts.problems > 0 ? (
              <Text style={[styles.meta, { color: colors.homeMuted }]}>{counts.problems} in Problems.</Text>
            ) : null}
            bulkPaused={bulkPaused}
            onCreatePin={createPin}
          />
        </View>
      </>
    );
  }

  const publishItems = data.items.filter((i) => i.status === 'cleaned' || i.status === 'confirmed' || i.status === 'cleaning');
  return (
    <>
      <Stack.Screen options={{ title: data.batch.title }} />
      <View style={{ flex: 1, backgroundColor: colors.homeBackground }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content}>
          {header}
          {view === 'check' && (
            <OneAtATimePanel items={data.items} patchItem={patchItem} reload={load}
              bulkPaused={bulkPaused} undo={undo} batchId={data.batch.id} onCreatePin={createPin} />
          )}
          {view === 'problems' && (
            <ProblemsView batchId={data.batch.id} items={data.items} patchItem={patchItem} reload={load} undo={undo} onCreatePin={createPin} />
          )}
          {view === 'all' && (
            <View style={{ gap: 12 }}>
              <AllFilterChips items={data.items} filter={allFilter} onFilter={setAllFilter} />
              {allFilter === 'matching' ? matchingPanel
                : allFilter === 'ready' || allFilter === 'cleaning' ? (
                  <PublishPanel batchId={data.batch.id} items={publishItems}
                    canPublish={data.batch.permission_public_display} services={data.services} publishing={data.publishing ?? null}
                    patchItem={patchItem} reload={load} />
                ) : <AllPhotosPanel items={data.items} filter={allFilter} />}
            </View>
          )}
          {tools}
        </ScrollView>
        <View style={styles.undoFloat} pointerEvents="box-none">
          <BulkUndoBar undo={undo} />
        </View>
      </View>
    </>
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
  const fg = kind === 'primary' ? colors.homeSurface : kind === 'danger' ? colors.destructive : colors.homeInk;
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

function UploadPanel({ batchId, token, onUploaded, onStart }: {
  batchId: string; token?: string; onUploaded: () => void; onStart?: () => void;
}) {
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
    onStart?.();
    // Refresh after the first photo lands (so the Matching view fills straight away), then every 5.
    let sinceRefresh = 4;
    await uploadAll(batchId, token, uploads, (key, outcome, error) => {
      setResults((r) => ({ ...r, [key]: { outcome, error } }));
      if (++sinceRefresh >= 5) { sinceRefresh = 0; onUploaded(); }
    });
    setUploading(false);
    onUploaded();
  }, [batchId, token, onUploaded, onStart]);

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
        One pin per photo. Photos uploaded before, to this or an earlier batch, are recognised and skipped (no matching cost).
      </Text>
      <Btn label="Choose photos" icon="image" onPress={async () => start(await pickPhotos())} disabled={uploading} />
      {pending.length > 0 && (
        <Text style={[styles.meta, { color: colors.homeInk }]}>
          {uploading ? 'Uploading… ' : ''}{done.length}/{pending.length} sent
          {dupes ? ` · ${dupes} uploaded before, skipped` : ''}{failed.length ? ` · ${failed.length} failed` : ''}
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

// ── All photos ───────────────────────────────────────────────────────────────

const ALL_PAGE = 60;
const STAGE_ORDER: StageKey[] = ['matching', 'review', 'nomatch', 'cleaning', 'ready', 'published', 'problems'];

/**
 * The All view's stage filter: everything, or one stage. Matching shows the
 * queue, Cleaning and Ready to publish open the publish grid.
 */
function AllFilterChips({ items, filter, onFilter }: { items: ListItem[]; filter: AllFilter; onFilter: (f: AllFilter) => void }) {
  const colors = useColors();
  const counts = useMemo(() => {
    const c = Object.fromEntries(STAGE_ORDER.map((k) => [k, 0])) as Record<StageKey, number>;
    for (const i of items) c[STAGE_OF[i.status]]++;
    return c;
  }, [items]);
  const chip = (key: AllFilter, label: string, n: number) => {
    const on = filter === key;
    return (
      <Pressable key={key} onPress={() => onFilter(key)} accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={6}
        style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
        <Text style={[styles.meta, { color: colors.homeInk, fontFamily: on ? 'Inter_600SemiBold' : 'Inter_400Regular' }]}>{label} {n}</Text>
      </Pressable>
    );
  };
  return (
    <View style={styles.rowWrap}>
      {chip('everything', 'Everything', items.length)}
      {STAGE_ORDER.map((k) => chip(k, STAGE_LABEL[k], counts[k]))}
    </View>
  );
}

/** Every photo in the batch (or one stage) with where it is now; find one by filename or matched pin. */
function AllPhotosPanel({ items, filter }: { items: ListItem[]; filter: AllFilter }) {
  const colors = useColors();
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(ALL_PAGE);
  useEffect(() => { setShown(ALL_PAGE); }, [filter, query]);
  const list = useMemo(() => filterAll(items, filter, query), [items, filter, query]);
  const stageColor = (k: StageKey) => (
    k === 'published' ? colors.owned
      : k === 'problems' ? colors.destructive
      : k === 'review' || k === 'nomatch' ? colors.wanted
      : k === 'matching' ? colors.homeMuted : colors.homeCoral);

  return (
    <View style={{ gap: 10 }}>
      <TextInput value={query} onChangeText={setQuery} placeholder="Find by filename or pin"
        placeholderTextColor={colors.homeMuted} accessibilityLabel="Find a photo"
        style={[styles.input, { borderColor: colors.homeLine, color: colors.homeInk, backgroundColor: colors.homeSurface }]} />
      {list.length === 0 ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>No photos here.</Text>
      ) : (
        <View style={styles.pickGrid}>
          {list.slice(0, shown).map((it) => {
            const stage = STAGE_OF[it.status];
            const pin = it.matchedTitle ?? (it.matched_pinhunt_id ? it.matched_pinhunt_id : it.topCandidate?.title ?? null);
            const thumb = it.status === 'published' || it.status === 'cleaned' ? it.cleanedUrl ?? it.originalUrl : it.originalUrl;
            return (
              <View key={it.id} style={[styles.publishTile, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
                  {thumb ? <Image source={{ uri: thumb }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
                </View>
                <View style={styles.rowWrap}>
                  <View style={[styles.stageDot, { backgroundColor: stageColor(stage) }]} />
                  <Text style={[styles.meta, { color: stageColor(stage), fontSize: 11, fontFamily: 'Inter_600SemiBold', flexShrink: 1 }]}>{statusLabel(it)}</Text>
                </View>
                <Text style={[styles.meta, { color: colors.homeInk, fontSize: 11 }]} numberOfLines={1}>{it.original_filename ?? it.id}</Text>
                {pin ? (
                  <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]} numberOfLines={2}>
                    {it.matched_pinhunt_id ? pin : `Suggested: ${pin}`}
                  </Text>
                ) : null}
                {it.status === 'failed' && it.error ? (
                  <Text style={[styles.meta, { color: colors.destructive, fontSize: 11 }]} numberOfLines={2}>{it.error}</Text>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
      {list.length > shown && <Btn label={`Show more (${list.length - shown} left)`} onPress={() => setShown((n) => n + ALL_PAGE)} />}
    </View>
  );
}

// ── Matching ─────────────────────────────────────────────────────────────────

/**
 * Photos waiting for a match: the ones being matched now (with how long
 * they've taken so far) and the queue behind them. A couple are matched at
 * once and each takes ~20 s, so a big drop takes a while to reach Review.
 */
/** Queued tiles shown at once (a big drop would otherwise load hundreds of thumbnails). */
const QUEUE_SHOWN = 40;

function MatchingPanel({ batchId, items, running, paused, configured, reload }: {
  batchId: string; items: ListItem[]; running: boolean; paused: boolean; configured: boolean; reload: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [starting, setStarting] = useState(false);
  const [stopAsk, setStopAsk] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopNote, setStopNote] = useState<string | null>(null);
  const view = useMemo(() => matchingView(items, nowMs), [items, nowMs]);
  const active = view.now.length > 0;
  // Tick the "matching for N s" counters once a second while something is matching.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  const total = view.now.length + view.queued.length;
  if (total === 0) {
    return <Text style={[styles.meta, { color: colors.homeMuted }]}>{stopNote ?? "Nothing waiting to be matched. New photos show up here as soon as they're uploaded."}</Text>;
  }
  // Queued photos but nothing matching and no loop running here: matching never started (or stopped).
  const stalled = configured && !paused && !running && !active && view.queued.length > 0;
  const start = async () => {
    setStarting(true);
    try { await api(`/admin/bulk-images/batches/${batchId}/process`, { method: 'POST', body: {} }); } catch { /* shown on reload */ }
    setStarting(false);
    reload();
  };

  // Stop matching (saves AI calls): queued photos are skipped; one being matched now finishes.
  const stop = async () => {
    setStopping(true);
    try {
      const out = await api<{ stopped: number }>(`/admin/bulk-images/batches/${batchId}/stop-matching`, { method: 'POST', body: {} });
      setStopNote(stopMatchingNote(out?.stopped ?? 0));
    } catch (e) {
      setStopNote(e instanceof Error ? `Couldn't stop matching: ${e.message}` : "Couldn't stop matching.");
    }
    setStopping(false);
    setStopAsk(false);
    reload();
  };

  const tile = (it: ListItem, caption: string, captionColor: string, busy: boolean) => (
    <View key={it.id} style={[styles.publishTile, { backgroundColor: colors.homeSurface, borderColor: busy ? colors.homeCoral : colors.homeLine }]}>
      <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
        {it.originalUrl ? <Image source={{ uri: it.originalUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
      </View>
      <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={1}>{it.original_filename ?? it.id}</Text>
      <View style={styles.rowWrap}>
        {busy ? <ActivityIndicator size="small" color={colors.homeCoral} /> : null}
        <Text style={[styles.meta, { color: captionColor }]}>{caption}</Text>
      </View>
    </View>
  );

  return (
    <View style={{ gap: 12 }}>
      <View style={[styles.quickBar, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        {active ? <ActivityIndicator size="small" color={colors.homeCoral} /> : null}
        <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>
          {view.now.length} matching now · {view.queued.length} queued
        </Text>
        {(active || running) && (
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            {roughDuration(view.etaSeconds)} left (each photo takes ~{TYPICAL_MATCH_S} s)
          </Text>
        )}
        <View style={{ flex: 1 }} />
        {stalled && <Btn kind="primary" icon="play" label={starting ? 'Starting…' : 'Start matching'} onPress={start} disabled={starting} />}
        {view.queued.length > 0 && !stopAsk && <Btn icon="square" label="Stop matching" onPress={() => setStopAsk(true)} disabled={stopping} />}
      </View>
      {stopAsk && view.queued.length > 0 && (
        <View style={[styles.quickBar, { backgroundColor: colors.homeSurface, borderColor: colors.wanted }]}>
          <Text style={[styles.meta, { color: colors.homeInk, flex: 1, minWidth: 180 }]}>
            Stop matching the {view.queued.length} queued photo{view.queued.length === 1 ? '' : 's'}? No more AI calls are spent on them. {view.now.length ? 'The one matching now finishes. ' : ''}They move to Problems, where Back to Check brings one back to be matched.
          </Text>
          <Btn kind="primary" icon="square" label={stopping ? 'Stopping…' : 'Stop them'} onPress={stop} disabled={stopping} />
          <Btn label="Keep matching" onPress={() => setStopAsk(false)} disabled={stopping} />
        </View>
      )}
      {stopNote && <Text style={[styles.meta, { color: colors.homeInk }]}>{stopNote}</Text>}
      {stalled && (
        <Text style={[styles.meta, { color: colors.wanted }]}>
          These photos are queued but nothing is matching them right now (the server may have restarted). Start matching to carry on.
        </Text>
      )}
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        Matched photos move to Review on their own; this page checks every few seconds.
      </Text>
      {view.now.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={[styles.photoLabel, { color: colors.homeInk }]}>Matching now</Text>
          <View style={styles.grid}>
            {view.now.map(({ item, seconds }) => tile(item, seconds == null ? 'Matching…' : `Matching · ${seconds} s`, colors.homeCoral, true))}
          </View>
        </View>
      )}
      {view.queued.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={[styles.photoLabel, { color: colors.homeInk }]}>Queued</Text>
          <View style={styles.grid}>
            {view.queued.slice(0, QUEUE_SHOWN).map((it, i) => tile(it, i === 0 ? 'Next' : `#${i + 1} in queue`, colors.homeMuted, false))}
          </View>
          {view.queued.length > QUEUE_SHOWN && (
            <Text style={[styles.meta, { color: colors.homeMuted }]}>…and {view.queued.length - QUEUE_SHOWN} more queued.</Text>
          )}
        </View>
      )}
    </View>
  );
}

// ── Review ───────────────────────────────────────────────────────────────────

/**
 * One at a time (the secondary mode, from the header): the seller's photo and
 * the selected candidate's reference picture side by side at the same size,
 * the top candidates as a thumbnail row (1–5), and the actions. Enter says
 * yes (or skips a photo of several pins), N moves on without answering,
 * S skips, F flags, / opens search. Confident suggestions can be said yes to
 * together from a grid. Every Yes waits for the Undo bar before it's sent.
 */
function OneAtATimePanel({ batchId, items, patchItem, reload, bulkPaused = false, undo, onCreatePin: createPin }: {
  batchId: string; items: ListItem[]; patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void; bulkPaused?: boolean;
  undo: UndoState; onCreatePin: (itemId: string, listing: ListingInfo | null | undefined) => void;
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
  const [cropping, setCropping] = useState(false);
  const searchRef = useRef<TextInput>(null);
  const detailCache = useRef(new Map<string, ItemDetail>());

  const queue = useMemo(() => items.filter((i) => CHECK_STATUSES.includes(i.status) && !undo.hidden.has(i.id)), [items, undo.hidden]);
  const confident = useMemo(() => queue.filter((i) => i.status === 'suggested' && i.match_band === 'confident' && i.match_verified !== false), [queue]);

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

  /** Yes: the photo leaves and is sent now; Undo takes it back (#1067). */
  const confirm = useCallback((c: Candidate | undefined, method?: 'manual_search') => {
    const id = currentId;
    if (!c || !id) return;
    setActionError(null);
    advance();
    undo.start({
      ids: [id],
      count: 1,
      run: async (send) => {
        try {
          await api(`/admin/bulk-images/items/${encodeURIComponent(id)}/confirm`, { method: 'POST', ...send, body: { pinhuntId: c.pinhuntId, method } });
          detailCache.current.delete(id);
          patchItem(id, { status: 'confirmed', matched_pinhunt_id: c.pinhuntId, matchedTitle: c.title });
        } catch (e) {
          setActionError(`Couldn't save the Yes for ${c.title} (${e instanceof Error ? e.message : 'failed'}). It's back in Check.`);
        }
        reload();
      },
      revert: async () => {
        detailCache.current.delete(id);
        try { return await unconfirmPhotos(api, batchId, [id], patchItem); } finally { reload(); }
      },
    });
  }, [currentId, advance, undo, api, patchItem, reload, batchId]);
  const skip = useCallback(() => act('skip', {}, { status: 'skipped' }), [act]);
  const flag = useCallback(() => act('flag', {}, { status: 'flagged' }), [act]);
  /** After Edit crop: matched again → it leaves Review; else show the new crop. */
  const onCropped = useCallback((id: string, status?: string) => {
    setCropping(false);
    detailCache.current.delete(id);
    if (status === 'uploaded') {
      patchItem(id, { status: 'uploaded' });
      advance();
    } else {
      fetchDetail(id).then(setDetail).catch((e) => setActionError(e.message));
    }
    reload();
  }, [patchItem, advance, fetchDetail, reload]);
  /** Back to the matching queue: it leaves Review and comes back once matched again. */
  const matchAgain = useCallback(() => act('rematch', {}, { status: 'uploaded' }), [act]);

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

  // Keyboard on web: Enter yes (skip for a photo of several pins) · 1–5 pick · N not this pin · S skip · F flag · / search.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (busy || !detail || gridOpen) return;
      if (e.key === 'Enter') { e.preventDefault(); if (multiPin) skip(); else if (current) confirm(current); }
      else if (/^[1-5]$/.test(e.key) && Number(e.key) <= row.length) setSelected(Number(e.key) - 1);
      else if (e.key === 'n' || e.key === 'N') advance();
      else if (e.key === 's' || e.key === 'S') skip();
      else if (e.key === 'f' || e.key === 'F') flag();
      else if (e.key === '/') { e.preventDefault(); setSearchOpen(true); setTimeout(() => searchRef.current?.focus(), 0); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, detail, gridOpen, row, current, multiPin, confirm, skip, flag, advance]);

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
          One at a time · {reviewed} answered · {queue.length} left
          {Platform.OS === 'web' ? '  ·  Enter yes · 1–5 choose · N not this pin · S skip · F flag · / search' : ''}
        </Text>
        <View style={{ flex: 1 }} />
        {confident.length > 0 && !bulkPaused && (
          <Btn kind="primary" icon="check-square" label={`Yes to all ${confident.length} confident…`} onPress={() => setGridOpen(true)} disabled={busy} />
        )}
      </View>

      {gridOpen && (
        <ConfidentGrid items={confident} onClose={() => setGridOpen(false)}
          onYes={(ids) => {
            setGridOpen(false);
            undo.start({
              ids,
              count: ids.length,
              run: async (send) => {
                try {
                  await api(`/admin/bulk-images/batches/${encodeURIComponent(batchId)}/confirm-confident`, { method: 'POST', ...send, body: { itemIds: ids } });
                  ids.forEach((id) => patchItem(id, { status: 'confirmed' }));
                } catch (e) {
                  setActionError(`Couldn't save the Yes (${e instanceof Error ? e.message : 'failed'}). They're back in Check.`);
                }
                reload();
              },
              revert: async () => {
                try { return await unconfirmPhotos(api, batchId, ids, patchItem); } finally { reload(); }
              },
            });
          }} />
      )}

      {!currentId ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>Nothing to check here right now.</Text>
      ) : !detail ? (
        actionError ? <Text style={{ color: colors.destructive }}>{actionError}</Text> : <ActivityIndicator color={colors.homeCoral} />
      ) : (
        <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, gap: 8 }]}>
          {detail.listing ? <ListingLine listing={detail.listing} /> : (
            <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{detail.item.original_filename}</Text>
          )}

          {multiPin && (
            <View style={[styles.notice, { borderColor: colors.destructive }]}>
              <Feather name="alert-triangle" size={14} color={colors.destructive} />
              <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
                This photo shows several pins. Skip it (Enter) — one photo of a set must not become one pin's photo. Splitting it into single pins is coming.
              </Text>
            </View>
          )}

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
                <Btn icon="check" label="Yes anyway" onPress={() => confirm(current)} disabled={busy || !current} />
              </>
            ) : (
              <>
                <Btn kind="primary" icon="check" label={selected === 0 ? 'Yes, this' : `Yes, candidate ${selected + 1}`}
                  onPress={() => confirm(current)} disabled={busy || !current} />
                <Btn icon="arrow-right" label="Not this pin" onPress={advance} disabled={busy || queue.length < 2} />
                <Btn icon="skip-forward" label="Skip photo" onPress={skip} disabled={busy} />
              </>
            )}
            <Btn icon="flag" label="Flag" onPress={flag} disabled={busy || detail.item.status === 'flagged'} />
            <Btn icon="refresh-cw" label="Match again" onPress={matchAgain} disabled={busy} />
            <Btn icon="crop" label="Edit crop" onPress={() => setCropping(true)} disabled={busy} />
            {!current && <Btn icon="plus-circle" label="Create new pin" onPress={() => createPin(detail.item.id, detail.listing)} disabled={busy} />}
            <Btn icon="search" label="Search" onPress={() => { setSearchOpen((o) => !o); setTimeout(() => searchRef.current?.focus(), 0); }} />
          </View>
          {actionError && <Text style={{ color: colors.destructive, fontSize: 13 }}>{actionError}</Text>}
          {cropping && (
            <CropModal keepLabel="Use the same match" item={{ id: detail.item.id, originalUrl: detail.item.originalUrl, pixian_calls: detail.item.pixian_calls }}
              onClose={() => setCropping(false)} onDone={(r) => onCropped(detail.item.id, r?.status)} />
          )}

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
                      ? `Pin & Pop #${searchResults.pinAndPopLink.id} is this catalogue pin. Check it, then say yes.`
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
                    <Btn label="Yes, this" onPress={() => confirm(c, 'manual_search')} disabled={busy} />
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

// ── Draft pins for no-match photos ───────────────────────────────────────────

interface DraftRow {
  itemId: string;
  photoUrl: string | null;
  filename: string | null;
  listing: { title: string | null; url: string | null } | null;
  pin: Candidate & { characters: string[] };
  /** Null when not sent yet (only the next few drafts carry them). */
  similar: Candidate[] | null;
}
interface DraftsData { drafts: DraftRow[]; canDraft: number; unmatched: number }

/**
 * No-match photos: "Make drafts" turns each into a hidden pending-review pin
 * filled from its listing; then one at a time: edit and Approve (pin goes
 * live, photo confirmed to it), "Yes, this" for a duplicate (held for the
 * Undo bar like every Yes), or Reject.
 */
function DraftsPanel({ batchId, reload, undo, onDrafted }: {
  batchId: string; reload: () => void; undo: UndoState;
  /** The photos that have a draft, so the No match list doesn't offer them twice. */
  onDrafted: (itemIds: string[]) => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [data, setData] = useState<DraftsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setData(await api<DraftsData>(`/admin/bulk-images/batches/${batchId}/drafts`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load drafts.');
    }
  }, [api, batchId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { onDrafted((data?.drafts ?? []).map((d) => d.itemId)); }, [data, onDrafted]);

  /** "Yes, this": an existing pin instead of the draft. Leaves now, sent after the Undo bar. */
  const yesExisting = (c: Candidate) => {
    const row = data?.drafts[0];
    if (!row) return;
    setError(null);
    setData((d) => d && { ...d, drafts: d.drafts.slice(1) });
    undo.start({
      ids: [row.itemId],
      count: 1,
      run: async (send) => {
        try {
          await api(`/admin/bulk-images/drafts/${encodeURIComponent(row.pin.pinhuntId)}/use-existing`, { method: 'POST', ...send, body: { pinhuntId: c.pinhuntId } });
        } catch (e) {
          setError(`Couldn't save the Yes (${e instanceof Error ? e.message : 'failed'}).`);
          setData((d) => d && { ...d, drafts: [row, ...d.drafts] });
        }
        reload();
      },
      undo: () => setData((d) => d && { ...d, drafts: [row, ...d.drafts.filter((x) => x.itemId !== row.itemId)] }),
    });
  };

  const current = data?.drafts[0] ?? null;
  useEffect(() => {
    if (!current) return;
    const p = current.pin;
    setForm({
      title: p.title ?? '', collection: p.collection ?? '', brand: p.brand ?? '', characters: (p.characters ?? []).join(', '),
      releaseYear: p.releaseYear ? String(p.releaseYear) : '', limitedEditionSize: p.limitedEditionSize ? String(p.limitedEditionSize) : '',
      origin: p.origin ?? '',
    });
  }, [current?.pin.pinhuntId]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (path: string, body: unknown) => {
    if (!current) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/bulk-images/drafts/${current.pin.pinhuntId}/${path}`, { method: 'POST', body });
      const next = data?.drafts[1];
      setData((d) => d && { ...d, drafts: d.drafts.slice(1) });
      if (next && !next.similar) load();
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };
  const makeDrafts = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/bulk-images/batches/${batchId}/drafts`, { method: 'POST', body: {} });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not make drafts.');
    } finally {
      setBusy(false);
    }
  };

  if (!data) return error ? <Text style={{ color: colors.destructive }}>{error}</Text> : <ActivityIndicator color={colors.homeCoral} />;

  const field = (key: string, label: string, opts: { numeric?: boolean; wide?: boolean } = {}) => (
    <View style={{ gap: 3, width: opts.wide ? '100%' : 160, flexGrow: opts.wide ? 0 : 1 }}>
      <Text style={[styles.meta, { color: colors.homeMuted }]}>{label}</Text>
      <TextInput value={form[key] ?? ''} onChangeText={(v) => setForm((f) => ({ ...f, [key]: v }))}
        keyboardType={opts.numeric ? 'number-pad' : 'default'} accessibilityLabel={label}
        style={[styles.input, { borderColor: colors.homeLine, color: colors.homeInk }]} />
    </View>
  );

  return (
    <View style={{ gap: 12 }}>
      <View style={[styles.quickBar, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        <Text style={[styles.meta, { color: colors.homeInk, flex: 1, minWidth: 200 }]}>
          {data.unmatched} photo{data.unmatched === 1 ? '' : 's'} with no match · {data.drafts.length} draft{data.drafts.length === 1 ? '' : 's'} to review
          {data.canDraft ? ` · ${data.canDraft} can get a draft from their listing` : ''}
        </Text>
        {!!data.canDraft && (
          <Btn kind="primary" icon="file-plus" label={busy ? 'Making drafts…' : `Make drafts (${data.canDraft})`} onPress={makeDrafts} disabled={busy} />
        )}
      </View>
      {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}

      {!current ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>No drafts to review.</Text>
      ) : (
        <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <View style={styles.compare}>
            <SidePhoto uri={current.photoUrl} label="Seller photo" caption={current.filename ?? undefined} size={260} />
            <View style={{ flex: 1, minWidth: 260, gap: 8 }}>
              <Text style={[styles.photoLabel, { color: colors.homeInk }]}>Draft pin {current.pin.pinhuntId} · filled from the listing</Text>
              {current.listing?.title ? <Text style={[styles.meta, { color: colors.homeMuted }]}>“{current.listing.title}”</Text> : null}
              {current.listing?.url ? <LinkText url={current.listing.url} label="Open the eBay listing" /> : null}
              <View style={styles.rowWrap}>
                {field('title', 'Name', { wide: true })}
                {field('collection', 'Set / series')}
                {field('characters', 'Characters (comma-separated)')}
                {field('releaseYear', 'Year', { numeric: true })}
                {field('limitedEditionSize', 'LE size', { numeric: true })}
                {field('origin', 'Where released')}
                {field('brand', 'Brand')}
              </View>
              <View style={styles.rowWrap}>
                <Btn kind="primary" icon="check" label="Approve new pin" disabled={busy || !form.title?.trim()}
                  onPress={() => act('approve', form)} />
                <Btn kind="danger" icon="x" label="Reject" disabled={busy} onPress={() => act('reject', {})} />
              </View>
            </View>
          </View>

          <Text style={[styles.photoLabel, { color: colors.homeInk }]}>
            {!current.similar ? 'Looking for similar catalogue pins…' : current.similar.length ? 'Is it one of these? (already in the catalogue)' : 'No similar catalogue pins found.'}
          </Text>
          <View style={styles.pickGrid}>
            {(current.similar ?? []).map((c) => (
              <View key={c.pinhuntId} style={[styles.pickTile, { borderWidth: 1, borderColor: colors.homeLine, width: 150 }]}>
                <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
                  {c.imageUrl ? <Image source={{ uri: c.imageUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                </View>
                <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={2}>{c.title}</Text>
                <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{[pinFacts(c), c.collection].filter(Boolean).join(' · ')}</Text>
                <Btn label="Yes, this" onPress={() => yesExisting(c)} disabled={busy} />
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const INFO_COLUMN = 300;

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
 * Yes to the confident suggestions together: each photo beside its match,
 * all ticked; untick any that look wrong, then Yes. Unticked ones stay
 * in the one-by-one review. Photos of several pins are never confirmed here.
 * The caller sends it (POST /batches/:id/confirm-confident) after the Undo bar.
 */
function ConfidentGrid({ items, onClose, onYes }: {
  items: ListItem[]; onClose: () => void; onYes: (ids: string[]) => void;
}) {
  const colors = useColors();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(items.map((i) => i.id)));
  const go = () => onYes([...ticked]);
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
        <Btn kind="primary" icon="check" label={`Yes to ${ticked.size}`} onPress={go} disabled={ticked.size === 0} />
        <Btn label="Cancel" onPress={onClose} />
      </View>
    </View>
  );
}

// ── Which pin is it? ─────────────────────────────────────────────────────────

/**
 * Correcting a match by picture (One at a time): the pins that look most like
 * the photo (picture index) and the batch's sets to browse as picture grids.
 * Tap a picture to select it, then "Yes, …". Loaded on request (one picture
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
          <Btn kind="primary" icon="check" label={`Yes, ${chosen.title}`} onPress={() => onUse(chosen)} disabled={busy} />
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
                <Text style={[styles.meta, { color: set === name ? colors.homeSurface : colors.homeInk }]}>{name}</Text>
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
  const cleaning = items.filter((i) => i.status === 'confirmed' || i.status === 'cleaning');
  const waiting = cleaning.length;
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
      ) : canPublish && !services.bulkAutomationPaused && (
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

      {cleaning.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={[styles.photoLabel, { color: colors.homeInk }]}>Being cleaned ({cleaning.length})</Text>
          <View style={styles.pickGrid}>
            {cleaning.map((item) => (
              <View key={item.id} style={[styles.publishTile, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
                  {item.originalUrl ? <Image source={{ uri: item.originalUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
                </View>
                <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 11 }]} numberOfLines={2}>
                  {item.matchedTitle ?? item.matched_pinhunt_id}
                </Text>
                <View style={styles.rowWrap}>
                  {item.status === 'cleaning' ? <ActivityIndicator size="small" color={colors.homeCoral} /> : null}
                  <Text style={[styles.meta, { color: colors.homeMuted, fontSize: 11 }]}>{statusLabel(item)}</Text>
                </View>
              </View>
            ))}
          </View>
          {ready.length > 0 && <Text style={[styles.photoLabel, { color: colors.homeInk }]}>Ready to publish ({ready.length})</Text>}
        </View>
      )}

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
                <Btn label="Don't replace" onPress={() => setReplace((r) => { const { [item.id]: _, ...rest } = r; return rest; })} />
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
        <CropModal keepLabel="Use the same match" item={cropping} onClose={() => setCropping(null)}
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
      <Feather name={icon} size={14} color={primary ? colors.homeSurface : colors.homeInk} />
    </TouchableOpacity>
  );
}

// ── Problems ─────────────────────────────────────────────────────────────────

/** Stopped by the server's size check before Pixian (api-server bulkImages/pipeline.ts SMALL_PHOTO_ERROR). */
export const isTooSmall = (item: Pick<ListItem, 'error'>) => (item.error ?? '').startsWith('Photo too small');

/** Why a photo is in Problems, grouped so temporary trouble can be retried in one go. */
export function problemReason(item: Pick<ListItem, 'status' | 'failed_stage' | 'error'>): { key: string; label: string; temporary: boolean } {
  if (item.status === 'skipped') return { key: 'skipped', label: 'Skipped', temporary: false };
  const e = item.error ?? '';
  if (/too many connections|temporary error|timed? ?out|timeout|fetch failed|ECONNRESET|socket hang|502|503|504|bad gateway|service unavailable/i.test(e)) {
    return { key: 'temporary', label: 'Temporary database or storage error', temporary: true };
  }
  if (/picture check couldn't run/i.test(e)) return { key: 'picture', label: "Picture check couldn't run", temporary: true };
  if (item.failed_stage === 'clean' && isTooSmall(item)) return { key: 'small', label: 'Photo too small (would look soft)', temporary: false };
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

  const run = async (path: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    try { await api(path, { method: 'POST', body }); } catch { /* shown on reload */ }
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
              <View style={styles.problemText}>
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
              {item.status === 'failed' && item.failed_stage === 'clean' && isTooSmall(item) && (
                <Btn icon="check" label="Use anyway" disabled={busy}
                  onPress={() => run(`/admin/bulk-images/items/${item.id}/retry`, { allowSmall: true })} />
              )}
              {item.status !== 'failed'
                ? <Btn icon="rotate-ccw" label="Back to Check" disabled={busy} onPress={() => run(`/admin/bulk-images/items/${encodeURIComponent(item.id)}/reopen`)} />
                : isTooSmall(item)
                  // Retrying would only stop again: skip it, or "Use anyway" above.
                  ? <Btn icon="x" label="Skip" disabled={busy}
                      onPress={() => run(`/admin/bulk-images/items/${item.id}/skip`, { notes: 'Photo too small to publish sharply.' })} />
                  : <Btn icon="refresh-cw" label="Retry" disabled={busy} onPress={() => run(`/admin/bulk-images/items/${item.id}/retry`)} />}
            </View>
          ))}
        </View>
      ))}
      {cropping && <CropModal keepLabel="Use the same match" item={cropping} onClose={() => setCropping(null)} onDone={() => { setCropping(null); reload(); }} />}
    </View>
  );
}

/**
 * Problems (#1055): photos with no match first (draft pins made from the
 * seller's listing, then the rest, each with Find pin, Create new pin and
 * Skip), then failed and skipped photos grouped by reason.
 */
function ProblemsView({ batchId, items, patchItem, reload, undo, onCreatePin }: {
  batchId: string; items: ListItem[]; patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void;
  undo: UndoState; onCreatePin: (itemId: string, listing: ListingInfo | null | undefined) => void;
}) {
  const colors = useColors();
  const [drafted, setDrafted] = useState<ReadonlySet<string>>(() => new Set());
  const onDrafted = useCallback((ids: string[]) => setDrafted(new Set(ids)), []);
  const unmatched = items.filter((i) => i.status === 'unmatched' && !undo.hidden.has(i.id));
  const others = items.filter((i) => (i.status === 'failed' || i.status === 'skipped') && !undo.hidden.has(i.id));
  return (
    <View style={{ gap: 16 }}>
      {unmatched.length > 0 && (
        <View style={{ gap: 10 }}>
          <Text style={[styles.h3, { color: colors.homeInk }]}>No match ({unmatched.length})</Text>
          <DraftsPanel batchId={batchId} reload={reload} undo={undo} onDrafted={onDrafted} />
          <NoMatchList batchId={batchId} items={unmatched.filter((i) => !drafted.has(i.id))} patchItem={patchItem} reload={reload} undo={undo} onCreatePin={onCreatePin} />
        </View>
      )}
      {(others.length > 0 || unmatched.length === 0) && (
        <View style={{ gap: 10 }}>
          {unmatched.length > 0 && <Text style={[styles.h3, { color: colors.homeInk }]}>Failed and skipped ({others.length})</Text>}
          <ProblemsPanel batchId={batchId} items={items} reload={reload} />
        </View>
      )}
    </View>
  );
}

/** Photos the matcher found nothing for (and no draft covers): find the pin, create it, or skip the photo. */
function NoMatchList({ batchId, items, patchItem, reload, undo, onCreatePin }: {
  batchId: string; items: ListItem[]; patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void;
  undo: UndoState; onCreatePin: (itemId: string, listing: ListingInfo | null | undefined) => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [find, setFind] = useState<FindPinTarget | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [cropping, setCropping] = useState<ListItem | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!items.length) return null;

  const detailOf = (it: ListItem) => api<ItemDetail>(`/admin/bulk-images/items/${encodeURIComponent(it.id)}`);
  const openFind = async (it: ListItem) => {
    setOpening(it.id);
    const detail = await detailOf(it).catch(() => undefined);
    setOpening(null);
    setFind({ item: it, detail });
  };
  const fail = (id: string, e: unknown) => setErrors((x) => ({ ...x, [id]: e instanceof Error ? e.message : 'Something went wrong.' }));
  const setState = async (id: string, path: 'skip' | 'flag') => {
    setFind(null);
    try {
      await api(`/admin/bulk-images/items/${encodeURIComponent(id)}/${path}`, { method: 'POST', body: {} });
      patchItem(id, { status: path === 'skip' ? 'skipped' : 'flagged' });
      reload();
    } catch (e) { fail(id, e); }
  };
  /** A pin found for a no-match photo: Yes straight away (there is no card to tick), with Undo. */
  const yes = (it: ListItem, c: Candidate) => {
    setFind(null);
    undo.start({
      ids: [it.id],
      count: 1,
      run: async (send) => {
        try {
          await api(`/admin/bulk-images/items/${encodeURIComponent(it.id)}/confirm`, { method: 'POST', ...send, body: { pinhuntId: c.pinhuntId, method: 'manual_search' } });
          patchItem(it.id, { status: 'confirmed', matched_pinhunt_id: c.pinhuntId, matchedTitle: c.title });
        } catch (e) { fail(it.id, e); }
        reload();
      },
      revert: async () => {
        try { return await unconfirmPhotos(api, batchId, [it.id], patchItem); } finally { reload(); }
      },
    });
  };
  const create = async (it: ListItem) => onCreatePin(it.id, (await detailOf(it).catch(() => undefined))?.listing);

  return (
    <View style={{ gap: 8 }}>
      {items.map((it) => (
        <View key={it.id} style={[styles.problem, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <View style={[styles.altImg, { backgroundColor: colors.homeTeal }]}>
            {it.originalUrl ? <Image source={{ uri: it.originalUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
          </View>
          <View style={styles.problemText}>
            <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]} numberOfLines={2}>{it.original_filename ?? it.id}</Text>
            {errors[it.id] ? <Text style={[styles.meta, { color: colors.destructive }]}>{errors[it.id]}</Text> : null}
          </View>
          <Btn kind="primary" icon="search" label={opening === it.id ? 'Opening…' : 'Find pin'} onPress={() => openFind(it)} disabled={!!opening} />
          <Btn icon="plus-circle" label="Create new pin" onPress={() => create(it)} />
          <Btn icon="skip-forward" label="Skip photo" onPress={() => setState(it.id, 'skip')} />
        </View>
      ))}
      <BulkFindPinSheet
        target={find}
        onClose={() => setFind(null)}
        onPick={(c) => find && yes(find.item, c)}
        onCreate={() => { if (find) { const f = find; setFind(null); onCreatePin(f.item.id, f.detail?.listing); } }}
        onCrop={() => { if (find) { const f = find; setFind(null); setTimeout(() => setCropping(f.item), Platform.OS === 'ios' ? 350 : 0); } }}
        onSkip={() => find && setState(find.item.id, 'skip')}
        onFlag={() => find && setState(find.item.id, 'flag')}
      />
      {cropping && (
        <CropModal keepLabel="Use the same match" item={{ id: cropping.id, originalUrl: cropping.originalUrl, pixian_calls: cropping.pixian_calls }}
          onClose={() => setCropping(null)}
          onDone={(r) => { if (r?.status === 'uploaded') patchItem(cropping.id, { status: 'uploaded' }); setCropping(null); reload(); }} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, gap: 14, paddingBottom: 96, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  undoFloat: { position: 'absolute', left: 16, right: 16, bottom: 16 },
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
  quickBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 10 },
  gridCard: { width: 300, maxWidth: '100%' },
  // Wraps: on a phone the buttons go under the text instead of squeezing it to nothing.
  problem: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 10 },
  problemText: { flex: 1, minWidth: 180, gap: 2 },
  stageDot: { width: 8, height: 8, borderRadius: 4 },
  thumb: { width: 104, borderWidth: 1, borderRadius: radius.md, padding: 5, gap: 2 },
  thumbImg: { width: '100%', height: 64, borderRadius: radius.sm, overflow: 'hidden' },
  pairTile: { width: 170, borderWidth: 2, borderRadius: radius.md, padding: 6, gap: 4 },
  pairImg: { width: 76, height: 76, borderRadius: radius.sm, overflow: 'hidden' },
  publishTile: { width: 132, borderWidth: 1, borderRadius: radius.md, padding: 6, gap: 3 },
  tileActions: { flexDirection: 'row', gap: 4 },
  iconBtn: { borderWidth: 1, borderRadius: 8, padding: 7 },
});
