/**
 * Admin — Board Scans (bulk catalogue image capture, Step A).
 *
 * Upload photos of pin trading boards with their permission record; the
 * API server finds each pin, matches it to the catalogue and cleans up the
 * crops worth publishing (routes/board-scans.ts). Review happens on
 * /admin/board-scan/[id]. Nothing is published from here.
 *
 * Up to 20 photos go in one drop (#926), sharing one permission record. They
 * are sent one at a time by lib/boardUploadQueue, which keeps going when the
 * admin leaves this screen. The last permission answers are remembered on
 * this device and can be reused in one tap.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useRouter, type Href } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import PictureIndexCard from '@/components/PictureIndexCard';
import { pickPhotos, type PendingUpload } from '@/utils/bulkImageUpload';
import {
  MAX_BOARD_PHOTOS,
  bindBoardUploadsToUser,
  clearFinishedBoards,
  queueBoards,
  retryBoard,
  useBoardUploads,
  type BoardPermission,
  type BoardUpload,
} from '@/lib/boardUploadQueue';
import { describeBoardPermission, loadBoardPermission, saveBoardPermission } from '@/lib/boardPermissionMemory';

interface BoardScanSummary {
  id: string;
  title: string | null;
  status: string;
  contributor_name: string | null;
  permission_basis: 'own_photo' | 'contributor_permission';
  permission_public_display: boolean;
  error: string | null;
  created_at: string;
}

const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  detecting: 'Finding pins…',
  matching: 'Matching…',
  cleaning: 'Cleaning photos…',
  ready: 'Ready to review',
  partial: 'Partly processed',
  failed: 'Failed',
};

type Basis = 'own_photo' | 'contributor_permission';

type PickedBoard = PendingUpload & { preview: string };

const UPLOAD_LABEL: Record<BoardUpload['state'], string> = {
  waiting: 'Waiting',
  sending: 'Sending…',
  sent: 'Sent',
  duplicate: 'Already scanned',
  failed: 'Not sent',
};

/** Web previews are object URLs: let them go once the photo is removed, sent or the screen closes. */
function releasePreview(p: PickedBoard) {
  if (p.preview.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(p.preview);
}

function withPreview(u: PendingUpload): PickedBoard {
  const preview = typeof u.source === 'string'
    ? u.source
    : typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(u.source) : '';
  return { ...u, preview };
}

const OFF_MESSAGE = 'Board scanning is not switched on for this server (BOARD_SCAN_ENABLED).';

export default function AdminBoardScansScreen() {
  const market = useFormatMarket();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { session, user } = useAuth();
  const token = session?.access_token;
  const userId = user?.id;

  const [scans, setScans] = useState<BoardScanSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [photos, setPhotos] = useState<PickedBoard[]>([]);
  const [lastAnswers, setLastAnswers] = useState<BoardPermission | null>(null);
  const [title, setTitle] = useState('');
  const [setHint, setSetHint] = useState('');
  const [basis, setBasis] = useState<Basis>('contributor_permission');
  const [contributorName, setContributorName] = useState('');
  const [contributorHandle, setContributorHandle] = useState('');
  const [evidence, setEvidence] = useState('');
  const [processing, setProcessing] = useState(false);
  const [publicDisplay, setPublicDisplay] = useState(false);
  const [notCatalogue, setNotCatalogue] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (!token) { setLoading(false); return; }
    try {
      if (isRefresh) setRefreshing(true);
      setError(null);
      const res = await fetch(`${API_BASE}/admin/board-scans`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 404) throw new Error(OFF_MESSAGE);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not load boards.');
      setScans(data.scans as BoardScanSummary[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load boards.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  useEffect(() => {
    let live = true;
    loadBoardPermission(userId).then((p) => { if (live) setLastAnswers(p); });
    return () => { live = false; };
  }, [userId]);

  // Another account on this device doesn't see (or keep sending) the last one's photos.
  useEffect(() => { bindBoardUploadsToUser(userId); }, [userId]);
  const uploads = useBoardUploads();
  const inFlight = uploads.filter((u) => u.state === 'waiting' || u.state === 'sending').length;
  const done = uploads.filter((u) => u.state === 'sent' || u.state === 'duplicate').length;

  // Each board that lands appears in "Recent boards".
  useEffect(() => { if (done > 0) load(); }, [done, load]);

  // A single photo opens its board once sent, as before; a drop of several stays here.
  const follow = useRef<string | null>(null);
  useEffect(() => {
    const u = follow.current ? uploads.find((x) => x.key === follow.current) : undefined;
    if (!u || (u.state !== 'sent' && u.state !== 'duplicate') || !u.scanId) return;
    follow.current = null;
    router.push(`/admin/board-scan/${u.scanId}` as Href);
  }, [uploads, router]);
  useEffect(() => () => { follow.current = null; }, []);

  const room = MAX_BOARD_PHOTOS - photos.length;

  const pick = useCallback(async (source: 'library' | 'camera') => {
    setFormError(null);
    if (room <= 0) { setFormError(`Up to ${MAX_BOARD_PHOTOS} photos at a time.`); return; }
    if (source === 'camera') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) { setFormError('Camera permission is needed to take a photo.'); return; }
      const shot = await ImagePicker.launchCameraAsync({ mediaTypes: 'images', quality: 0.92, exif: false });
      const asset = shot.canceled ? null : shot.assets?.[0];
      if (!asset) return;
      setPhotos((prev) => [...prev, withPreview({ key: `${asset.uri}:${Date.now()}`, name: asset.fileName ?? 'Board photo', source: asset.uri })]);
      return;
    }
    const picked = await pickPhotos(room);
    if (!picked.length) return;
    setPhotos((prev) => [...prev, ...picked.map(withPreview)].slice(0, MAX_BOARD_PHOTOS));
  }, [room]);

  const removePhoto = useCallback((key: string) => {
    setPhotos((prev) => {
      prev.filter((p) => p.key === key).forEach(releasePreview);
      return prev.filter((p) => p.key !== key);
    });
  }, []);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => { photosRef.current.forEach(releasePreview); }, []);

  const applyLastAnswers = useCallback(() => {
    if (!lastAnswers) return;
    setBasis(lastAnswers.basis);
    setContributorName(lastAnswers.contributorName ?? '');
    setContributorHandle(lastAnswers.contributorHandle ?? '');
    setEvidence(lastAnswers.evidence ?? '');
    setProcessing(lastAnswers.processing);
    setPublicDisplay(lastAnswers.publicDisplay);
    setNotCatalogue(lastAnswers.notThirdPartyCatalogue);
  }, [lastAnswers]);

  const contributor = basis === 'contributor_permission';
  const canUpload = photos.length > 0 && processing && notCatalogue &&
    (!contributor || (contributorName.trim().length > 0 && evidence.trim().length > 0));

  const upload = useCallback(() => {
    if (!token || !photos.length) return;
    setFormError(null);
    const permission: BoardPermission = {
      basis,
      contributorName: contributor ? contributorName.trim() : undefined,
      contributorHandle: contributor ? contributorHandle.trim() || undefined : undefined,
      evidence: evidence.trim() || undefined,
      processing,
      publicDisplay,
      notThirdPartyCatalogue: notCatalogue,
    };
    const keys = queueBoards(userId, token, photos, { title: title.trim() || undefined, setHint: setHint.trim() || undefined, permission });
    follow.current = keys.length === 1 ? keys[0] : null;
    void saveBoardPermission(userId, permission);
    setLastAnswers(permission);
    photos.forEach(releasePreview);
    setPhotos([]);
    setTitle('');
    setSetHint('');
  }, [token, photos, title, setHint, basis, contributor, contributorName, contributorHandle, evidence, processing, publicDisplay, notCatalogue, userId]);

  const card = [styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderRadius: radius.lg }];
  const input = [styles.input, { borderColor: colors.homeLine, color: colors.homeInk, backgroundColor: colors.homeBackground }];
  const toggle = (label: string, value: boolean, set: (v: boolean) => void, hint?: string) => (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.toggleLabel, { color: colors.homeInk }]}>{label}</Text>
        {hint ? <Text style={[styles.hint, { color: colors.homeMuted }]}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={set} accessibilityLabel={label} />
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Board Scans' }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.homeBackground }}
        contentContainerStyle={{ padding: 16, paddingBottom: (Platform.OS === 'web' ? 24 : insets.bottom + 16), gap: 16 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.homeCoral} />}
      >
        <Text style={[styles.intro, { color: colors.homeMuted }]}>
          Photograph boards of up to about 30 pins each, up to {MAX_BOARD_PHOTOS} photos at a time. Each pin is found, matched to the
          catalogue and, when the crop is good enough, cleaned up as a catalogue photo for you to approve. Nothing is published until you approve it.
        </Text>

        {uploads.length > 0 && (
          <View style={card}>
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>
                {inFlight > 0 ? 'Sending boards' : 'Boards sent'}
              </Text>
              {inFlight === 0 && (
                <TouchableOpacity onPress={clearFinishedBoards} accessibilityRole="button">
                  <Text style={[styles.link, { color: colors.homeCoral }]}>Clear</Text>
                </TouchableOpacity>
              )}
            </View>
            <Text style={[styles.hint, { color: colors.homeMuted }]}>
              {done} of {uploads.length} sent{inFlight > 0 ? '. You can leave this screen: sending carries on.' : '.'}
            </Text>
            <View style={[styles.progressTrack, { backgroundColor: colors.homeLine }]}>
              <View style={[styles.progressFill, { backgroundColor: colors.homeCoral, width: `${Math.round((done / uploads.length) * 100)}%` }]} />
            </View>
            {uploads.map((u) => (
              <View key={u.key} style={styles.uploadRow}>
                <TouchableOpacity
                  style={{ flex: 1 }}
                  disabled={!u.scanId}
                  onPress={() => u.scanId && router.push(`/admin/board-scan/${u.scanId}` as Href)}
                >
                  <Text style={[styles.uploadName, { color: colors.homeInk }]} numberOfLines={1}>{u.name}</Text>
                  {u.error ? <Text style={[styles.hint, { color: colors.destructive }]} numberOfLines={2}>{u.error}</Text> : null}
                </TouchableOpacity>
                {u.state === 'sending' ? <ActivityIndicator size="small" color={colors.homeCoral} /> : null}
                <Text style={[styles.status, { color: u.state === 'failed' ? colors.destructive : colors.homeMuted }]}>{UPLOAD_LABEL[u.state]}</Text>
                {u.state === 'failed' && token ? (
                  <TouchableOpacity onPress={() => retryBoard(u.key, token)} accessibilityRole="button">
                    <Text style={[styles.link, { color: colors.homeCoral }]}>Try again</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ))}
          </View>
        )}

        <View style={card}>
          <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>New boards</Text>
          {photos.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbRow}>
              {photos.map((p, i) => (
                <View key={p.key} style={styles.thumbWrap}>
                  {p.preview ? <Image source={{ uri: p.preview }} style={[styles.thumb, { borderColor: colors.homeLine }]} resizeMode="cover" /> : null}
                  <TouchableOpacity
                    onPress={() => removePhoto(p.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove photo ${i + 1}`}
                    style={[styles.thumbRemove, { backgroundColor: colors.homeInk }]}
                  >
                    <Feather name="x" size={12} color={colors.homeSurface} />
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>
          )}
          {photos.length > 0 && (
            <Text style={[styles.hint, { color: colors.homeMuted }]}>
              {photos.length} {photos.length === 1 ? 'photo' : 'photos'} chosen{room > 0 ? `, room for ${room} more` : ' (the most at a time)'}.
            </Text>
          )}
          {room > 0 && (
            <View style={styles.pickRow}>
              {Platform.OS !== 'web' && (
                <TouchableOpacity style={[styles.pickBtn, photos.length > 0 && styles.pickBtnSmall, { borderColor: colors.homeLine }]} onPress={() => pick('camera')}>
                  <Feather name="camera" size={20} color={colors.homeCoral} />
                  <Text style={[styles.pickText, { color: colors.homeInk }]}>Take photo</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={[styles.pickBtn, photos.length > 0 && styles.pickBtnSmall, { borderColor: colors.homeLine }]} onPress={() => pick('library')}>
                <Feather name="upload" size={20} color={colors.homeCoral} />
                <Text style={[styles.pickText, { color: colors.homeInk }]}>{photos.length > 0 ? 'Add photos' : 'Choose photos'}</Text>
              </TouchableOpacity>
            </View>
          )}

          <TextInput style={input} placeholder={photos.length > 1 ? 'Label, numbered per photo' : 'Label (e.g. Toy Story board)'} placeholderTextColor={colors.homeMuted} value={title} onChangeText={setTitle} />
          <TextInput
            style={input}
            placeholder="Set on this board (optional)"
            placeholderTextColor={colors.homeMuted}
            value={setHint}
            onChangeText={setSetHint}
            accessibilityLabel="Set on this board"
          />
          <Text style={[styles.hint, { color: colors.homeMuted }]}>
            If most pins are from one set, e.g. "Tails of Friendship": matching looks there first. Confirming a pin also teaches the board its set.
          </Text>

          {lastAnswers && (
            <TouchableOpacity
              onPress={applyLastAnswers}
              accessibilityRole="button"
              style={[styles.reuse, { borderColor: colors.homeLine, backgroundColor: colors.homeBackground }]}
            >
              <Feather name="rotate-ccw" size={16} color={colors.homeCoral} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.toggleLabel, { color: colors.homeInk }]}>Same permission as last time</Text>
                <Text style={[styles.hint, { color: colors.homeMuted }]} numberOfLines={2}>{describeBoardPermission(lastAnswers)}</Text>
              </View>
              <Text style={[styles.link, { color: colors.homeCoral }]}>Use</Text>
            </TouchableOpacity>
          )}

          <Text style={[styles.label, { color: colors.homeInk }]}>{photos.length > 1 ? 'Whose photos are these?' : 'Whose photo is this?'}</Text>
          <View style={styles.segment}>
            {([['contributor_permission', "A collector's"], ['own_photo', 'Taken by PinHunt']] as const).map(([value, label]) => (
              <TouchableOpacity
                key={value}
                onPress={() => setBasis(value)}
                style={[styles.segmentBtn, { borderColor: colors.homeLine, backgroundColor: basis === value ? colors.homeAqua : 'transparent' }]}
              >
                <Text style={[styles.segmentText, { color: colors.homeInk }]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {contributor && (
            <>
              <TextInput style={input} placeholder="Collector's name (required)" placeholderTextColor={colors.homeMuted} value={contributorName} onChangeText={setContributorName} />
              <TextInput style={input} placeholder="Facebook / Instagram handle" placeholderTextColor={colors.homeMuted} value={contributorHandle} onChangeText={setContributorHandle} autoCapitalize="none" />
            </>
          )}
          <TextInput
            style={[input, { minHeight: 60 }]}
            multiline
            placeholder={contributor
              ? 'Where the permission is recorded (required) — e.g. "Facebook message 11 Nov 2026, screenshot in the rights folder"'
              : 'Notes (optional)'}
            placeholderTextColor={colors.homeMuted}
            value={evidence}
            onChangeText={setEvidence}
          />

          {toggle('Permission to crop and process', processing, setProcessing, 'Required — the photo is cut into pins, matched by AI services (OpenAI, Google Vertex AI) and cleaned up (Pixian). Tell the collector.')}
          {toggle('Permission to display publicly', publicDisplay, setPublicDisplay, 'Needed to publish crops as catalogue photos. Without it the board is matched only.')}
          {toggle('Not taken from Pin & Pop or another catalogue/website', notCatalogue, setNotCatalogue, 'Catalogue images from other sources must never be published as PinHunt photos.')}

          {formError ? <Text style={[styles.error, { color: colors.destructive }]}>{formError}</Text> : null}
          <TouchableOpacity
            disabled={!canUpload}
            onPress={upload}
            style={[styles.primary, { backgroundColor: colors.homeCoral, opacity: !canUpload ? 0.5 : 1 }]}
          >
            <Text style={[styles.primaryText, { color: colors.homeSurface }]}>
              {photos.length > 1 ? `Scan ${photos.length} boards` : 'Scan board'}
            </Text>
          </TouchableOpacity>
        </View>

        <PictureIndexCard token={token} />

        <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Recent boards</Text>
        {loading ? (
          <ActivityIndicator color={colors.homeCoral} />
        ) : error ? (
          <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>
        ) : scans.length === 0 ? (
          <Text style={[styles.hint, { color: colors.homeMuted }]}>No boards yet.</Text>
        ) : (
          scans.map((s) => (
            <TouchableOpacity key={s.id} style={card} onPress={() => router.push(`/admin/board-scan/${s.id}` as Href)}>
              <View style={styles.rowBetween}>
                <Text style={[styles.scanTitle, { color: colors.homeInk }]} numberOfLines={1}>
                  {s.title || 'Untitled board'}
                </Text>
                <Text style={[styles.status, { color: s.status === 'failed' ? colors.destructive : colors.homeCoral }]}>
                  {STATUS_LABEL[s.status] ?? s.status}
                </Text>
              </View>
              <Text style={[styles.hint, { color: colors.homeMuted }]}>
                {formatDate(s.created_at, 'medium', { market })} · {s.permission_basis === 'own_photo' ? 'PinHunt photo' : `From ${s.contributor_name ?? 'a collector'}`}
                {s.permission_public_display ? '' : ' · not for public display'}
              </Text>
              {s.error ? <Text style={[styles.hint, { color: colors.destructive }]} numberOfLines={2}>{s.error}</Text> : null}
            </TouchableOpacity>
          ))
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  intro: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  card: { borderWidth: 1, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  thumbRow: { gap: 8, paddingTop: 4, paddingRight: 4 },
  thumbWrap: { position: 'relative' },
  thumb: { width: 76, height: 76, borderRadius: 8, borderWidth: 1 },
  thumbRemove: { position: 'absolute', top: -4, right: -4, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  pickBtnSmall: { paddingVertical: 12 },
  reuse: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 10, padding: 10 },
  link: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  progressTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: 3 },
  uploadRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 },
  uploadName: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  pickRow: { flexDirection: 'row', gap: 10 },
  pickBtn: { flex: 1, borderWidth: 1, borderStyle: 'dashed', borderRadius: 10, paddingVertical: 24, alignItems: 'center', gap: 6 },
  pickText: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, fontFamily: 'Inter_400Regular' },
  label: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  segment: { flexDirection: 'row', gap: 8 },
  segmentBtn: { flex: 1, borderWidth: 1, borderRadius: 8, paddingVertical: 8, alignItems: 'center' },
  segmentText: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  toggleLabel: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  hint: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  error: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  primary: { borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  primaryText: { color: '#fff', fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  scanTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold', flex: 1 },
  status: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
});
