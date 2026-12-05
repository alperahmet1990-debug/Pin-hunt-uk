/**
 * Admin Bulk Image Matcher — one batch (App Creator only, staging first).
 *
 *   Dashboard  counts for every stage, auto-refreshing while work runs.
 *   Upload     drag-and-drop (web) or choose photos; a few at a time.
 *   Review     Quick review: a grid of photos beside their best match,
 *              confident ones pre-ticked, "Confirm ticked" confirms them all.
 *              No match? "Create new pin" opens the pin editor pre-filled
 *              from the seller's listing; saving confirms the photo to it.
 *              One at a time: each photo beside its best catalogue match. Enter
 *              confirms, 1–5 picks another candidate, S skips, F flags,
 *              / searches the catalogue. Advances automatically.
 *   No match   draft pins made from the seller's listing (hidden, pending
 *              review), one at a time: edit and Approve, pick the existing
 *              pin it duplicates, or Reject.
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
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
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
  topCandidate: { pinhuntId: string; title: string } | null;
  pixian_calls: number;
  published_image_url: string | null;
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
interface BatchData {
  batch: { id: string; title: string; supplier_name: string; permission_public_display: boolean; stats?: { setHints?: string[]; accuracy?: BatchAccuracy; tokens?: { input: number; output: number } } };
  accuracyRunning?: boolean;
  summary: Summary;
  running: { match: boolean; clean: boolean };
  paused: { match?: string; clean?: string };
  services: { matching: boolean; pixian: boolean };
  items: ListItem[];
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

const REVIEW: Status[] = ['suggested', 'unmatched', 'flagged'];
const WORKING: Status[] = ['uploaded', 'matching', 'confirmed', 'cleaning'];
type Tab = 'review' | 'drafts' | 'publish' | 'problems';
type ReviewFilter = 'all' | 'confident' | 'unsure' | 'unmatched' | 'flagged';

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
  const [toolsOpen, setToolsOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<BatchData>(`/admin/bulk-images/batches/${batchId}`));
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
  useFocusEffect(useCallback(() => { if (data) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [load]));

  // Refresh while anything is still being worked on.
  const busy = !!data && (data.items.some((i) => WORKING.includes(i.status)) || data.running.match || data.running.clean || !!data.accuracyRunning);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [busy, load]);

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

  return (
    <>
      <Stack.Screen options={{ title: data.batch.title }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <Text style={[styles.meta, { color: colors.homeMuted }]}>
          Supplied by {data.batch.supplier_name}
          {data.batch.permission_public_display ? '' : ' · no public display permission — photos can\'t be published'}
        </Text>

        <View style={styles.stats}>
          <Stat label="Uploaded" value={s.total} />
          <Stat label="Matching" value={s.awaitingMatching} busy={data.running.match} />
          <Stat label="To review" value={s.awaitingReview} />
          <Stat label="Confirmed" value={s.confirmed} />
          <Stat label="Cleaned" value={s.cleaned} busy={data.running.clean} />
          <Stat label="Published" value={s.published} />
          <Stat label="Failed / skipped / unmatched" value={problems + s.counts.unmatched} warn={problems > 0} />
        </View>

        {!data.services.matching && <Notice text="AI matching isn't configured on this server — photos will wait as uploaded." />}
        {!data.services.pixian && <Notice text="Pixian isn't configured on this server — confirmed photos will wait for clean-up." />}
        {data.paused.match && <Notice text={data.paused.match} />}
        {data.paused.clean && <Notice text={data.paused.clean} />}

        <Pressable onPress={() => setToolsOpen((o) => !o)} style={styles.toolsToggle}>
          <Feather name={toolsOpen ? 'chevron-down' : 'chevron-right'} size={14} color={colors.homeCoral} />
          <Text style={[styles.meta, { color: colors.homeCoral }]}>Batch tools: upload, sets, accuracy check</Text>
        </Pressable>
        {toolsOpen && (
          <>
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
            <UploadPanel batchId={data.batch.id} token={session?.access_token} onUploaded={load} />
          </>
        )}

        <View style={styles.tabs}>
          <TabButton label={`Review (${s.awaitingReview})`} on={tab === 'review'} onPress={() => setTab('review')} />
          <TabButton label={`No match (${s.counts.unmatched})`} on={tab === 'drafts'} onPress={() => setTab('drafts')} />
          <TabButton label={`Publish (${s.awaitingPublish})`} on={tab === 'publish'} onPress={() => setTab('publish')} />
          <TabButton label={`Problems (${problems})`} on={tab === 'problems'} onPress={() => setTab('problems')} />
        </View>

        {tab === 'review' && (
          <AutoConfirmBar batchId={data.batch.id} suggested={data.items.filter((i) => i.status === 'suggested').length} reload={load} />
        )}
        {tab === 'review' && <ReviewPanel items={data.items} patchItem={patchItem} reload={load} />}
        {tab === 'drafts' && <DraftsPanel batchId={data.batch.id} reload={load} />}
        {tab === 'publish' && (
          <PublishPanel items={data.items.filter((i) => i.status === 'cleaned' || i.status === 'confirmed' || i.status === 'cleaning')}
            canPublish={data.batch.permission_public_display} patchItem={patchItem} reload={load} />
        )}
        {tab === 'problems' && <ProblemsPanel batchId={data.batch.id} items={data.items} reload={load} />}
      </ScrollView>
    </>
  );
}

// ── Draft pins for no-match photos ───────────────────────────────────────────

interface DraftRow {
  itemId: string;
  photoUrl: string | null;
  filename: string | null;
  listing: { title: string | null; url: string | null } | null;
  pin: Candidate & { characters: string[] };
  similar: Candidate[];
}
interface DraftsData { drafts: DraftRow[]; canDraft: number; unmatched: number }

/**
 * No-match photos: "Make drafts" turns each into a hidden pending-review pin
 * filled from its listing; then one at a time: edit and Approve (pin goes
 * live, photo confirmed to it), "It's this pin" for a duplicate, or Reject.
 */
function DraftsPanel({ batchId, reload }: { batchId: string; reload: () => void }) {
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
      setData((d) => d && { ...d, drafts: d.drafts.slice(1) });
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
            <Photo uri={current.photoUrl} label="Seller photo" caption={current.filename ?? undefined} />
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
            {current.similar.length ? 'Is it one of these? (already in the catalogue)' : 'No similar catalogue pins found.'}
          </Text>
          <View style={styles.pickGrid}>
            {current.similar.map((c) => (
              <View key={c.pinhuntId} style={[styles.pickTile, { borderWidth: 1, borderColor: colors.homeLine, width: 150 }]}>
                <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
                  {c.imageUrl ? <Image source={{ uri: c.imageUrl }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                </View>
                <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={2}>{c.title}</Text>
                <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{[pinFacts(c), c.collection].filter(Boolean).join(' · ')}</Text>
                <Btn label="It's this pin" onPress={() => act('use-existing', { pinhuntId: c.pinhuntId })} disabled={busy} />
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

// ── Auto-confirm ─────────────────────────────────────────────────────────────

interface AutoConfirmCounts { eligible: number; confirmed: number; suggested: number; reasons: Record<string, number> }

/**
 * "Auto-confirm N": photos whose 99% match the seller's listing points to as
 * well (server: services/bulkImages/autoConfirm.ts). Counted when the list
 * changes; confirmed in one press, as you.
 */
function AutoConfirmBar({ batchId, suggested, reload }: { batchId: string; suggested: number; reload: () => void }) {
  const colors = useColors();
  const api = useApi();
  const [counts, setCounts] = useState<AutoConfirmCounts | null>(null);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!suggested) { setCounts(null); return; }
    let live = true;
    api<AutoConfirmCounts>(`/admin/bulk-images/batches/${batchId}/auto-confirm`, { method: 'POST', body: {} })
      .then((c) => { if (live) setCounts(c); })
      .catch(() => { if (live) setCounts(null); });
    return () => { live = false; };
  }, [api, batchId, suggested]);

  const run = async () => {
    setWorking(true);
    setError(null);
    try {
      const r = await api<AutoConfirmCounts>(`/admin/bulk-images/batches/${batchId}/auto-confirm`, { method: 'POST', body: { apply: true } });
      setDone(r.confirmed);
      setCounts((c) => c && { ...c, eligible: 0 });
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Auto-confirm failed.');
    } finally {
      setWorking(false);
    }
  };

  if (!counts?.eligible && done === null) return null;
  return (
    <View style={[styles.quickBar, { backgroundColor: colors.homeSurface, borderColor: colors.owned }]}>
      <Feather name="zap" size={16} color={colors.owned} />
      <Text style={[styles.meta, { color: colors.homeInk, flex: 1, minWidth: 200 }]}>
        {counts?.eligible
          ? `${counts.eligible} photo${counts.eligible === 1 ? '' : 's'} matched at 99% or more, and the seller's listing points to the same pin.`
          : `Auto-confirmed ${done} photo${done === 1 ? '' : 's'}.`}
      </Text>
      {!!counts?.eligible && (
        <Btn kind="primary" icon="check-circle" label={working ? 'Confirming…' : `Auto-confirm ${counts.eligible}`} onPress={run} disabled={working} />
      )}
      {error && <Text style={{ color: colors.destructive, fontSize: 12 }}>{error}</Text>}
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

function Stat({ label, value, busy, warn }: { label: string; value: number; busy?: boolean; warn?: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.stat, { backgroundColor: colors.homeSurface, borderColor: warn ? colors.destructive : colors.homeLine }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={[styles.statValue, { color: colors.homeInk }]}>{value}</Text>
        {busy && <ActivityIndicator size="small" color={colors.homeCoral} />}
      </View>
      <Text style={[styles.statLabel, { color: colors.homeMuted }]}>{label}</Text>
    </View>
  );
}

function Notice({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View style={[styles.notice, { borderColor: colors.wanted }]}>
      <Feather name="alert-circle" size={14} color={colors.wanted} />
      <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>{text}</Text>
    </View>
  );
}

function TabButton({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <TouchableOpacity onPress={onPress}
      style={[styles.tab, { backgroundColor: on ? colors.homeCoral : colors.homeSurface, borderColor: on ? colors.homeCoral : colors.homeLine }]}>
      <Text style={{ color: on ? colors.homeHeroText : colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
    </TouchableOpacity>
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

function Photo({ uri, label, caption, size = 260 }: { uri?: string | null; label: string; caption?: string; size?: number }) {
  const colors = useColors();
  return (
    <View style={{ gap: 4, width: size, maxWidth: '100%' }}>
      <Text style={[styles.photoLabel, { color: colors.homeInk }]}>{label}</Text>
      <View style={[styles.photoBox, { width: '100%', backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
        {uri ? <Image source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : (
          <View style={styles.center}><Feather name="image" size={20} color={colors.homeMuted} /></View>
        )}
      </View>
      {caption && <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={2}>{caption}</Text>}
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

function ReviewPanel({ items, patchItem, reload }: {
  items: ListItem[]; patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const router = useRouter();
  const createPin = useCallback((itemId: string, listing: ListingInfo | null | undefined) => {
    router.push({ pathname: '/admin/pin/[id]' as never, params: newPinParams(itemId, listing) });
  }, [router]);
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [mode, setMode] = useState<'quick' | 'detail'>('quick');
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const searchRef = useRef<TextInput>(null);
  const detailCache = useRef(new Map<string, ItemDetail>());

  const queue = useMemo(() => items.filter((i) => {
    if (!REVIEW.includes(i.status)) return false;
    if (filter === 'confident') return i.status === 'suggested' && i.match_band === 'confident';
    if (filter === 'unsure') return i.status === 'suggested' && i.match_band !== 'confident';
    if (filter === 'unmatched') return i.status === 'unmatched';
    if (filter === 'flagged') return i.status === 'flagged';
    return true;
  }), [items, filter]);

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

  const candidates = detail?.item.candidates ?? [];
  const confirm = useCallback((c: Candidate | undefined, method?: 'manual_search') => {
    if (!c) return;
    act('confirm', { pinhuntId: c.pinhuntId, method }, { status: 'confirmed', matched_pinhunt_id: c.pinhuntId, matchedTitle: c.title });
  }, [act]);
  const skip = useCallback(() => act('skip', {}, { status: 'skipped' }), [act]);
  const flag = useCallback(() => act('flag', {}, { status: 'flagged' }), [act]);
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

  // Keyboard shortcuts on web: Enter confirm · 1–5 pick · S skip · F flag · / search.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (mode !== 'detail') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (busy || !detail) return;
      if (e.key === 'Enter' && candidates.length) { e.preventDefault(); confirm(candidates[selected]); }
      else if (/^[1-5]$/.test(e.key) && Number(e.key) <= candidates.length) setSelected(Number(e.key) - 1);
      else if (e.key === 's' || e.key === 'S') skip();
      else if (e.key === 'f' || e.key === 'F') flag();
      else if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, busy, detail, candidates, selected, confirm, skip, flag]);

  const reviewTotal = items.filter((i) => REVIEW.includes(i.status)).length;
  const reviewed = items.filter((i) => ['confirmed', 'cleaning', 'cleaned', 'published', 'skipped'].includes(i.status)).length;
  const filters: Array<[ReviewFilter, string]> = [
    ['all', 'All'], ['confident', 'Confident'], ['unsure', 'Possible / uncertain'], ['unmatched', 'No match'], ['flagged', 'Flagged'],
  ];

  const refFor = (c: Candidate, refs: Record<string, PinAndPopRef>) =>
    c.imageUrl
      ? { uri: c.imageUrl, caption: 'PinHunt catalogue photo' }
      : refs[c.pinhuntId]?.imageUrl
        ? { uri: refs[c.pinhuntId].imageUrl!, caption: `Pin & Pop reference #${refs[c.pinhuntId].externalId ?? '?'} · admin only` }
        : { uri: null, caption: 'No reference image' };

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.rowWrap}>
        {filters.map(([k, label]) => (
          <Pressable key={k} onPress={() => setFilter(k)}
            style={[styles.chip, { borderColor: filter === k ? colors.homeCoral : colors.homeLine, backgroundColor: filter === k ? colors.homeAqua : 'transparent' }]}>
            <Text style={{ color: colors.homeInk, fontSize: 12, fontFamily: 'Inter_500Medium' }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.rowWrap}>
        <Text style={[styles.meta, { color: colors.homeMuted, flexShrink: 1 }]}>
          {reviewed} reviewed · {reviewTotal} left{queue.length !== reviewTotal ? ` (${queue.length} in this filter)` : ''}
          {mode === 'detail' && Platform.OS === 'web' ? '  ·  Enter confirm · 1–5 choose · S skip · F flag · / search' : ''}
        </Text>
        <View style={{ flex: 1 }} />
        <TabButton label="Quick review" on={mode === 'quick'} onPress={() => setMode('quick')} />
        <TabButton label="One at a time" on={mode === 'detail'} onPress={() => setMode('detail')} />
      </View>

      {mode === 'quick' ? (
        <QuickReview queue={queue} patchItem={patchItem} reload={reload} fetchDetail={fetchDetail}
          onOpen={(id) => { setCurrentId(id); setMode('detail'); }} onCreatePin={createPin} />
      ) : !currentId ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>Nothing to review here right now.</Text>
      ) : !detail ? (
        actionError ? <Text style={{ color: colors.destructive }}>{actionError}</Text> : <ActivityIndicator color={colors.homeCoral} />
      ) : (
        <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <View style={styles.compare}>
            <Photo uri={detail.item.originalUrl} label="Uploaded photo" caption={detail.item.original_filename ?? undefined} />
            {candidates[selected] ? (() => {
              const c = candidates[selected];
              const ref = refFor(c, detail.pinAndPop);
              return (
                <View style={{ gap: 6, flexShrink: 1 }}>
                  <Photo uri={ref.uri} label={selected === 0 ? 'Best match' : `Candidate ${selected + 1}`} caption={ref.caption} />
                  <BandBadge band={selected === 0 ? detail.item.match_band : null} confidence={c.confidence} />
                  <Text style={[styles.h3, { color: colors.homeInk }]}>{c.title}</Text>
                  <Text style={[styles.meta, { color: colors.homeMuted }]}>
                    {c.pinhuntId} · {c.collection} · {c.brand}{c.edition ? ` · ${c.edition}` : ''}
                  </Text>
                  {pinFacts(c) ? <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>{pinFacts(c)}</Text> : null}
                  {c.characters.length > 0 && <Text style={[styles.meta, { color: colors.homeMuted }]}>{c.characters.join(', ')}</Text>}
                  {detail.pinAndPop[c.pinhuntId]?.pageUrl ? <LinkText url={detail.pinAndPop[c.pinhuntId].pageUrl!} label="View on Pin & Pop" /> : null}
                  {c.reasoning ? <Text style={[styles.meta, { color: colors.homeInk }]}>“{c.reasoning}”</Text> : null}
                </View>
              );
            })() : (
              <View style={{ gap: 6, flexShrink: 1, maxWidth: 260 }}>
                <BandBadge band="none" />
                <Text style={[styles.meta, { color: colors.homeInk }]}>No likely catalogue match. Search the catalogue below, skip, or flag.</Text>
              </View>
            )}
          </View>

          {detail.listing && (
            <ListingPanel listing={detail.listing} refs={detail.pinAndPop} candidates={candidates} busy={busy}
              onShow={(i) => setSelected(i)} onUse={(c) => confirm(c, 'manual_search')} />
          )}

          {detail.item.match_band && detail.item.match_band !== 'confident' && candidates.length > 0 && (
            <Text style={[styles.meta, { color: colors.wanted }]}>
              {detail.item.match_verified ? 'Checked against reference images, but not certain.' : 'Not checked against a reference image — compare carefully.'}
            </Text>
          )}

          {candidates.length > 1 && (
            <View style={styles.rowWrap}>
              {candidates.map((c, i) => {
                const ref = refFor(c, detail.pinAndPop);
                const on = i === selected;
                return (
                  <Pressable key={c.pinhuntId} onPress={() => setSelected(i)}
                    style={[styles.alt, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
                    <View style={[styles.altImg, { backgroundColor: colors.homeAqua }]}>
                      {ref.uri ? <Image source={{ uri: ref.uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                    </View>
                    <Text style={[styles.meta, { color: colors.homeInk }]} numberOfLines={2}>{i + 1}. {c.title}</Text>
                    {pinFacts(c) ? <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{pinFacts(c)}</Text> : null}
                    <Text style={[styles.meta, { color: colors.homeMuted }]}>{c.confidence ?? '–'}%</Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <View style={styles.rowWrap}>
            <Btn kind="primary" icon="check" label={selected === 0 ? 'Confirm match' : `Confirm candidate ${selected + 1}`}
              onPress={() => confirm(candidates[selected])} disabled={busy || candidates.length === 0} />
            <Btn icon="skip-forward" label="Skip" onPress={skip} disabled={busy} />
            <Btn icon="flag" label="Flag as uncertain" onPress={flag} disabled={busy || detail.item.status === 'flagged'} />
            <Btn icon="refresh-cw" label="Match again" onPress={matchAgain} disabled={busy} />
            <Btn icon="plus-circle" label="Create new pin" onPress={() => createPin(detail.item.id, detail.listing)} disabled={busy} />
          </View>
          {actionError && <Text style={{ color: colors.destructive, fontSize: 13 }}>{actionError}</Text>}

          <View style={[styles.searchRow]}>
            <TextInput ref={searchRef} value={query} onChangeText={setQuery} onSubmitEditing={search}
              placeholder="Search the catalogue (name, set, character, PHUK id), or paste a Pin & Pop link" placeholderTextColor={colors.homeMuted}
              style={[styles.input, { flex: 1, borderColor: colors.homeLine, color: colors.homeInk }]} />
            <Btn icon="search" label="Search" onPress={search} disabled={searching} />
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
  );
}

// ── Quick review (grid) ──────────────────────────────────────────────────────

const QUICK_PAGE = 12;

/**
 * Many photos at once: each card shows the uploaded photo beside its chosen
 * catalogue pin. Confident matches start ticked; "Confirm ticked" confirms
 * them all. Tap a candidate thumbnail to switch the pin; "More" opens the
 * one-at-a-time view (listing details, search, look-alikes).
 */
function QuickReview({ queue, patchItem, reload, fetchDetail, onOpen, onCreatePin }: {
  queue: ListItem[];
  patchItem: (id: string, p: Partial<ListItem>) => void;
  reload: () => void;
  fetchDetail: (id: string) => Promise<ItemDetail>;
  onOpen: (id: string) => void;
  onCreatePin: (itemId: string, listing: ListingInfo | null | undefined) => void;
}) {
  const colors = useColors();
  const api = useApi();
  const page = useMemo(() => queue.slice(0, QUICK_PAGE), [queue]);
  const [details, setDetails] = useState<Record<string, ItemDetail>>({});
  const [choice, setChoice] = useState<Record<string, number>>({});
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const seen = useRef(new Set<string>());
  const [working, setWorking] = useState(false);
  const [doing, setDoing] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Load the cards on this page (and the next page in the background).
  useEffect(() => {
    let live = true;
    for (const it of queue.slice(0, QUICK_PAGE * 2)) {
      if (details[it.id]) continue;
      fetchDetail(it.id).then((d) => {
        if (!live) return;
        setDetails((m) => ({ ...m, [it.id]: d }));
        if (!seen.current.has(it.id)) {
          seen.current.add(it.id);
          if (it.status === 'suggested' && it.match_band === 'confident' && d.item.candidates.length > 0) {
            setTicked((s) => new Set(s).add(it.id));
          }
        }
      }).catch(() => {});
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue]);

  const candidateFor = (id: string): Candidate | undefined => details[id]?.item.candidates[choice[id] ?? 0];
  const tickedOnPage = page.filter((i) => ticked.has(i.id) && candidateFor(i.id));

  const run = useCallback(async (ids: string[], path: 'confirm' | 'skip') => {
    setWorking(true);
    setDoing(new Set(ids));
    const failed: Record<string, string> = {};
    const one = async (id: string) => {
      const c = details[id]?.item.candidates[choice[id] ?? 0];
      if (path === 'confirm' && !c) return;
      try {
        await api(`/admin/bulk-images/items/${id}/${path}`, { method: 'POST', body: path === 'confirm' ? { pinhuntId: c!.pinhuntId } : {} });
        patchItem(id, path === 'confirm'
          ? { status: 'confirmed', matched_pinhunt_id: c!.pinhuntId, matchedTitle: c!.title }
          : { status: 'skipped' });
        setTicked((s) => { const n = new Set(s); n.delete(id); return n; });
      } catch (e) {
        failed[id] = e instanceof Error ? e.message : 'Failed';
      }
    };
    // A few at a time, so the server isn't flooded.
    const rest = [...ids];
    await Promise.all(Array.from({ length: Math.min(4, rest.length) }, async () => {
      while (rest.length) await one(rest.shift()!);
    }));
    setErrors((e) => ({ ...e, ...failed }));
    setDoing(new Set());
    setWorking(false);
    reload();
  }, [api, details, choice, patchItem, reload]);

  const setTick = (id: string, on: boolean) => setTicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });

  if (page.length === 0) {
    return <Text style={[styles.meta, { color: colors.homeMuted }]}>Nothing to review here right now.</Text>;
  }

  return (
    <View style={{ gap: 12 }}>
      <View style={[styles.quickBar, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        <Btn kind="primary" icon="check-circle" label={working ? 'Working…' : `Confirm ticked (${tickedOnPage.length})`}
          onPress={() => run(tickedOnPage.map((i) => i.id), 'confirm')} disabled={working || tickedOnPage.length === 0} />
        <Btn icon="skip-forward" label={`Skip ticked (${tickedOnPage.length})`}
          onPress={() => run(tickedOnPage.map((i) => i.id), 'skip')} disabled={working || tickedOnPage.length === 0} />
        <View style={{ flex: 1 }} />
        <Pressable onPress={() => setTicked(new Set(page.filter((i) => details[i.id]?.item.candidates.length).map((i) => i.id)))}>
          <Text style={[styles.meta, { color: colors.homeCoral }]}>Tick all</Text>
        </Pressable>
        <Pressable onPress={() => setTicked(new Set())}>
          <Text style={[styles.meta, { color: colors.homeCoral }]}>Untick all</Text>
        </Pressable>
      </View>
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        Showing {page.length} of {queue.length}. Confident matches start ticked — untick any that are wrong, then confirm. The next photos appear as these are done.
      </Text>

      <View style={styles.grid}>
        {page.map((it) => {
          const d = details[it.id];
          const cands = d?.item.candidates ?? [];
          const idx = choice[it.id] ?? 0;
          const c = cands[idx];
          const ref = c ? (c.imageUrl ?? d?.pinAndPop[c.pinhuntId]?.imageUrl ?? pickPicture(c, d?.pinAndPop ?? {})) : null;
          const on = ticked.has(it.id);
          const busyHere = doing.has(it.id);
          return (
            <View key={it.id} style={[styles.quickCard, {
              backgroundColor: colors.homeSurface,
              borderColor: on ? colors.homeCoral : colors.homeLine,
              opacity: busyHere ? 0.5 : 1,
            }]}>
              <Pressable onPress={() => c && setTick(it.id, !on)} style={styles.quickHead} disabled={!c}>
                <Feather name={on ? 'check-square' : 'square'} size={18} color={c ? colors.homeCoral : colors.homeLine} />
                <BandBadge band={it.status === 'unmatched' ? 'none' : it.match_band} confidence={idx === 0 ? it.top_confidence : c?.confidence} />
                {it.status === 'flagged' && <Text style={[styles.meta, { color: colors.wanted }]}>Flagged</Text>}
              </Pressable>

              <View style={{ flexDirection: 'row', gap: 6 }}>
                {[it.originalUrl, ref].map((uri, k) => (
                  <View key={k} style={[styles.quickImg, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
                    {uri ? <Image source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : (
                      <View style={styles.center}>
                        {d || k === 0 ? <Feather name="image" size={18} color={colors.homeMuted} /> : <ActivityIndicator color={colors.homeCoral} />}
                      </View>
                    )}
                  </View>
                ))}
              </View>
              <View style={{ flexDirection: 'row' }}>
                <Text style={[styles.meta, { color: colors.homeMuted, flex: 1 }]}>Seller photo</Text>
                <Text style={[styles.meta, { color: colors.homeMuted, flex: 1 }]}>Catalogue pin</Text>
              </View>

              {c ? (
                <View style={{ gap: 2 }}>
                  <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]} numberOfLines={2}>{c.title}</Text>
                  <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{[pinFacts(c), c.collection].filter(Boolean).join(' · ')}</Text>
                </View>
              ) : (
                <Text style={[styles.meta, { color: colors.homeMuted }]}>{d ? 'No likely match: create the pin, or open More to search.' : 'Loading…'}</Text>
              )}

              {cands.length > 1 && (
                <View style={{ flexDirection: 'row', gap: 4 }}>
                  {cands.slice(0, 4).map((x, i) => {
                    const pic = x.imageUrl ?? d?.pinAndPop[x.pinhuntId]?.imageUrl ?? null;
                    return (
                      <Pressable key={x.pinhuntId} onPress={() => setChoice((m) => ({ ...m, [it.id]: i }))}
                        accessibilityRole="button" accessibilityLabel={`Use candidate ${i + 1}: ${x.title}`}
                        style={[styles.quickThumb, { borderColor: i === idx ? colors.homeCoral : colors.homeLine, backgroundColor: colors.homeAqua }]}>
                        {pic ? <Image source={{ uri: pic }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : (
                          <Text style={[styles.meta, { color: colors.homeMuted, textAlign: 'center' }]}>{i + 1}</Text>
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {d && !c ? (
                <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                  <Btn kind="primary" icon="plus-circle" label="Create new pin" onPress={() => onCreatePin(it.id, d.listing)} disabled={working} />
                  <Btn icon="skip-forward" label="Skip" onPress={() => run([it.id], 'skip')} disabled={working} />
                  <Btn icon="maximize-2" label="More" onPress={() => onOpen(it.id)} disabled={working} />
                </View>
              ) : (
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Btn kind="primary" icon="check" label="Confirm" onPress={() => run([it.id], 'confirm')} disabled={working || !c} />
                  <Btn icon="skip-forward" label="Skip" onPress={() => run([it.id], 'skip')} disabled={working} />
                  <Btn icon="maximize-2" label="More" onPress={() => onOpen(it.id)} disabled={working} />
                </View>
              )}
              {errors[it.id] && <Text style={{ color: colors.destructive, fontSize: 12 }}>{errors[it.id]}</Text>}
            </View>
          );
        })}
      </View>
    </View>
  );
}

// ── From the seller's listing ────────────────────────────────────────────────

/**
 * What an authorised seller's eBay listing said about this photo: its title
 * (linked to the listing), what was read from it, eBay's item specifics, and
 * the catalogue pins the listing pointed to (each can be shown or used).
 */
function ListingPanel({ listing, refs, candidates, busy, onShow, onUse }: {
  listing: ListingInfo; refs: Record<string, PinAndPopRef>; candidates: Candidate[]; busy: boolean;
  onShow: (index: number) => void; onUse: (c: Candidate) => void;
}) {
  const colors = useColors();
  const [specificsOpen, setSpecificsOpen] = useState(false);
  const r = listing.read;
  const facts: Array<[string, string | null]> = [
    ['Year', r.year ? String(r.year) : null],
    ['Edition', r.editionSize ? `LE ${r.editionSize}` : r.editionType],
    ['Where', r.location],
    ['Characters', r.characters.length ? r.characters.join(', ') : null],
    ['Series', r.series ?? r.set],
    ['Pin name', r.pinName],
  ];
  const specifics = Object.entries(listing.itemSpecifics ?? {});
  const checkLabel: Record<string, string> = {
    missing_image: 'Listing clearly matches one catalogue pin (no photo yet)',
    has_image: 'Listing clearly matches a catalogue pin that already has a photo',
    ambiguous: 'Listing matches several catalogue pins: the photo decides',
    possible_new_pin: 'Listing matches no catalogue pin well: possibly not in the catalogue',
    not_a_pin: 'Not a single pin',
  };
  return (
    <View style={[styles.card, { borderColor: colors.homeLine, backgroundColor: colors.homeAqua, gap: 8 }]}>
      <Text style={[styles.photoLabel, { color: colors.homeInk }]}>
        From the seller's listing{listing.photoPosition > 0 ? ` · photo ${listing.photoPosition + 1}` : ''}
      </Text>
      <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>{listing.title ?? listing.externalId}</Text>
      {listing.url ? <LinkText url={listing.url} label={listing.source === 'seller_upload' ? 'Open source' : 'Open the eBay listing'} /> : null}
      <View style={styles.rowWrap}>
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <View key={k} style={[styles.chip, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}>
            <Text style={[styles.meta, { color: colors.homeInk }]}>{k}: {v}</Text>
          </View>
        ))}
      </View>
      {specifics.length > 0 && (
        <Pressable onPress={() => setSpecificsOpen((o) => !o)}>
          <Text style={[styles.meta, { color: colors.homeCoral }]}>{specificsOpen ? 'Hide' : 'Show'} eBay item specifics ({specifics.length})</Text>
        </Pressable>
      )}
      {specificsOpen && specifics.map(([k, v]) => (
        <Text key={k} style={[styles.meta, { color: colors.homeMuted }]}>{k}: {v.join(', ')}</Text>
      ))}
      {listing.check && checkLabel[listing.check] ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>{checkLabel[listing.check]}</Text>
      ) : null}
      {listing.candidates.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={[styles.meta, { color: colors.homeInk }]}>Catalogue pins the listing points to (best first):</Text>
          {listing.candidates.map((c, i) => {
            const shown = candidates.findIndex((x) => x.pinhuntId === c.pinhuntId);
            const pic = c.imageUrl ?? refs[c.pinhuntId]?.imageUrl ?? null;
            return (
              <View key={c.pinhuntId} style={[styles.searchResult, { borderColor: colors.homeLine }]}>
                <View style={[styles.altImg, { backgroundColor: colors.homeSurface }]}>
                  {pic ? <Image source={{ uri: pic }} style={{ width: '100%', height: '100%' }} resizeMode="contain" /> : null}
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>{i + 1}. {c.title}</Text>
                  <Text style={[styles.meta, { color: colors.homeMuted }]}>{c.pinhuntId} · {c.collection}{pinFacts(c) ? ` · ${pinFacts(c)}` : ''}</Text>
                  {refs[c.pinhuntId]?.pageUrl ? <LinkText url={refs[c.pinhuntId].pageUrl!} label="View on Pin & Pop" /> : null}
                </View>
                {shown >= 0
                  ? <Btn label={`Show (#${shown + 1})`} onPress={() => onShow(shown)} disabled={busy} />
                  : <Btn label="Use this pin" onPress={() => onUse(c)} disabled={busy} />}
              </View>
            );
          })}
        </View>
      )}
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

function PublishPanel({ items, canPublish, patchItem, reload }: {
  items: ListItem[]; canPublish: boolean; patchItem: (id: string, p: Partial<ListItem>) => void; reload: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [replace, setReplace] = useState<Record<string, string>>({}); // item id → existing image URL
  const [bulk, setBulk] = useState<'idle' | 'confirming' | 'running'>('idle');
  const [cropping, setCropping] = useState<ListItem | null>(null);

  const ready = items.filter((i) => i.status === 'cleaned');
  const waiting = items.length - ready.length;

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

  const publishAll = async () => {
    setBulk('running');
    // One at a time: each is a storage upload + catalogue write.
    for (const item of ready) if (!replace[item.id]) await publish(item);
    setBulk('idle');
    reload();
  };

  return (
    <View style={{ gap: 12 }}>
      {!canPublish && <Notice text="This batch has no public display permission, so nothing in it can be published." />}
      {waiting > 0 && <Text style={[styles.meta, { color: colors.homeMuted }]}>{waiting} confirmed photo{waiting === 1 ? '' : 's'} still being cleaned…</Text>}
      {ready.length === 0 ? (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>No cleaned photos waiting.</Text>
      ) : canPublish && (
        bulk === 'confirming' ? (
          <View style={[styles.notice, { borderColor: colors.homeCoral }]}>
            <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
              Publish all {ready.length} cleaned photos shown below? Pins that already have a photo are left for you to confirm one by one.
            </Text>
            <Btn label="Cancel" onPress={() => setBulk('idle')} />
            <Btn kind="primary" label="Publish all" onPress={publishAll} />
          </View>
        ) : (
          <Btn kind="primary" icon="upload" label={bulk === 'running' ? 'Publishing…' : `Publish all ${ready.length} shown`}
            onPress={() => setBulk('confirming')} disabled={bulk === 'running'} />
        )
      )}
      <View style={styles.grid}>
        {ready.map((item) => (
          <View key={item.id} style={[styles.card, styles.gridCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Photo uri={item.originalUrl} label="Uploaded" size={130} />
              <Photo uri={item.cleanedUrl} label="Cleaned (Pixian)" size={130} />
            </View>
            <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]} numberOfLines={2}>
              {item.matchedTitle ?? item.matched_pinhunt_id}
            </Text>
            <Text style={[styles.meta, { color: colors.homeMuted }]}>{item.matched_pinhunt_id} · Pixian calls: {item.pixian_calls}</Text>
            {replace[item.id] ? (
              <View style={{ gap: 6 }}>
                <Text style={[styles.meta, { color: colors.wanted }]}>This pin already has a catalogue photo:</Text>
                <Photo uri={replace[item.id]} label="Current photo" size={130} />
                <View style={styles.rowWrap}>
                  <Btn label="Keep current" onPress={() => setReplace((r) => { const { [item.id]: _, ...rest } = r; return rest; })} />
                  <Btn kind="danger" label="Replace it" onPress={() => publish(item, true)} disabled={busyId === item.id} />
                </View>
              </View>
            ) : (
              <View style={styles.rowWrap}>
                <Btn kind="primary" icon="check" label="Publish" onPress={() => publish(item)} disabled={!canPublish || busyId === item.id || bulk === 'running'} />
                <Btn icon="crop" label="Crop & clean" onPress={() => setCropping(item)} disabled={busyId === item.id} />
                <Btn icon="edit-2" label="Change match" onPress={() => simple(item, 'reopen', { status: 'suggested' })} disabled={busyId === item.id} />
              </View>
            )}
            {errors[item.id] ? <Text style={{ color: colors.destructive, fontSize: 12 }}>{errors[item.id]}</Text> : null}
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

function ProblemsPanel({ batchId, items, reload }: { batchId: string; items: ListItem[]; reload: () => void }) {
  const colors = useColors();
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [cropping, setCropping] = useState<ListItem | null>(null);
  const failed = items.filter((i) => i.status === 'failed');
  const skipped = items.filter((i) => i.status === 'skipped');
  const STAGE: Record<string, string> = { match: 'Matching', clean: 'Pixian clean-up', publish: 'Publishing' };

  const run = async (path: string) => {
    setBusy(true);
    try { await api(path, { method: 'POST', body: {} }); } catch { /* shown on reload */ }
    setBusy(false);
    reload();
  };

  return (
    <View style={{ gap: 10 }}>
      {failed.length > 0 && (
        <Btn kind="primary" icon="refresh-cw" label={`Retry all ${failed.length} failed`} disabled={busy}
          onPress={() => run(`/admin/bulk-images/batches/${batchId}/retry-failed`)} />
      )}
      {failed.length === 0 && skipped.length === 0 && <Text style={[styles.meta, { color: colors.homeMuted }]}>No problems.</Text>}
      {[...failed, ...skipped].map((item) => (
        <View key={item.id} style={[styles.problem, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <View style={[styles.altImg, { backgroundColor: colors.homeAqua }]}>
            {item.originalUrl ? <Image source={{ uri: item.originalUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]} numberOfLines={1}>
              {item.original_filename ?? item.id}
            </Text>
            <Text style={[styles.meta, { color: item.status === 'failed' ? colors.destructive : colors.homeMuted }]} numberOfLines={2}>
              {item.status === 'failed' ? `${STAGE[item.failed_stage ?? ''] ?? 'Step'} failed: ${item.error ?? 'unknown error'}` : 'Skipped'}
            </Text>
          </View>
          {item.status === 'failed' && item.failed_stage === 'clean' && (
            <Btn icon="crop" label="Crop & clean" disabled={busy} onPress={() => setCropping(item)} />
          )}
          {item.status === 'failed'
            ? <Btn icon="refresh-cw" label="Retry" disabled={busy} onPress={() => run(`/admin/bulk-images/items/${item.id}/retry`)} />
            : <Btn icon="rotate-ccw" label="Back to review" disabled={busy} onPress={() => run(`/admin/bulk-images/items/${item.id}/reopen`)} />}
        </View>
      ))}
      {cropping && <CropModal item={cropping} onClose={() => setCropping(null)} onDone={() => { setCropping(null); reload(); }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, gap: 14, paddingBottom: 48, maxWidth: 1100, width: '100%', alignSelf: 'center' },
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
  quickBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 10 },
  quickCard: { width: 220, maxWidth: '100%', borderWidth: 2, borderRadius: radius.lg, padding: 10, gap: 6 },
  quickHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  quickImg: { flex: 1, aspectRatio: 1, borderWidth: 1, borderRadius: radius.md, overflow: 'hidden' },
  quickThumb: { width: 40, height: 40, borderWidth: 2, borderRadius: radius.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  toolsToggle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cropBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  cropSheet: { borderRadius: radius.lg, padding: 16, gap: 10, maxWidth: 680, width: '100%' },
  cropRect: { position: 'absolute', borderWidth: 2, backgroundColor: 'rgba(255,255,255,0.15)' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: radius.md, padding: 10 },
});
