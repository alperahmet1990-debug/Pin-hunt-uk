/**
 * Bulk Image Matcher: "Crop to the pin". Shared by the batch screen
 * (app/admin/bulk-images/[batchId].tsx) and Live photos' Needs fixing / All
 * (components/admin/live/PublishedPhotosPanel.tsx); kept out of the route files so
 * expo-router never treats a route module as a library.
 *
 * Edited like a board scan's box (components/admin/BoxAdjust.tsx): the
 * editor shows the seller's FIRST upload with the current crop drawn on it
 * (GET /items/:id → crop), so a crop can be moved, tightened or widened again
 * with its corner handles. Dragging on the photo outside the box draws a new
 * one. Only the box is sent to Pixian, so neighbouring pins on a board aren't
 * kept in the cleaned result. A published photo is cleaned again and its pin
 * keeps the old photo until the new one is published.
 *
 * After saving a photo that isn't confirmed yet, it offers to match it again
 * from the new crop (POST /items/:id/rematch); a confirmed one is just cleaned again.
 *
 * If the first upload can't be loaded (older API), the current photo is
 * shown with no box and the box is sent as drawn on it, as before.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View,
  type GestureResponderEvent,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { DragHandle, adjustBox, type Box, type BoxHandle } from '@/components/admin/BoxAdjust';
import { WithReference, sheetMaxWidth } from '@/components/admin/ReferencePane';

export interface CropItem {
  id: string;
  originalUrl: string | null;
  pixian_calls: number;
}

/** What the editor opens on: GET /admin/bulk-images/items/:id → crop. */
export interface CropStart {
  sourceUrl: string | null;
  /** [left, top, right, bottom] as fractions of the first upload; null = the whole photo. */
  box: number[] | null;
  /** The box is the admin's saved crop (saving it unchanged does nothing). */
  saved: boolean;
  /** Degrees clockwise the first upload is turned (straightened); the box is on the turned photo. Older API: absent. */
  rotate?: number;
  /** "oval": white outside the oval that fits the box before clean-up. Older API: absent (box). */
  shape?: CropShape;
}

export type CropShape = 'box' | 'oval';

/** Size of a w×h photo turned by `deg` (about its centre, the canvas grown to fit, as the server's sharp rotate). */
export function turnedSize(w: number, h: number, deg: number) {
  const r = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(r)); const s = Math.abs(Math.sin(r));
  return { w: w * c + h * s, h: w * s + h * c };
}

/** A turn kept within -180…180, to a tenth of a degree. */
export function normTurn(deg: number) {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  const r = Math.round(d * 10) / 10;
  return r === 0 ? 0 : r;
}

/** Smallest crop, as a fraction of each side (the server's parseBox limit). */
export const MIN_CROP_SIDE = 0.1;

export const toBox = (b: number[]): Box => ({ x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] });
export const fromBox = (b: Box): number[] => [b.x, b.y, b.x + b.w, b.y + b.h];

/** Same box to within ~half a pixel of a 1000 px photo (the server's sameCropBox). */
export function sameCrop(a: Box | null, b: Box | null): boolean {
  if (!a || !b) return false;
  const fa = fromBox(a); const fb = fromBox(b);
  return fa.every((v, i) => Math.abs(v - fb[i]) < 5e-4);
}

/** Whether the box can be saved: big enough, and not the saved crop unchanged. */
export function canSaveCrop(box: Box | null, start: Box | null, saved: boolean): boolean {
  if (!box || box.w < MIN_CROP_SIDE || box.h < MIN_CROP_SIDE) return false;
  return !(saved && sameCrop(box, start));
}

export function useAdminFetch() {
  const { session } = useAuth();
  const token = session?.access_token;
  return useCallback(async (path: string, body?: object) => {
    const res = await fetch(`${API_BASE}/admin/bulk-images${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data;
  }, [token]);
}

function Btn({ label, onPress, primary, disabled, icon, accessibilityLabel, testID }: {
  label: string; onPress: () => void; primary?: boolean; disabled?: boolean;
  icon?: React.ComponentProps<typeof Feather>['name'];
  accessibilityLabel?: string; testID?: string;
}) {
  const colors = useColors();
  const fg = primary ? colors.homeSurface : colors.homeInk;
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} testID={testID}
      style={[styles.btn, {
        backgroundColor: primary ? colors.homeCoral : 'transparent',
        borderColor: primary ? colors.homeCoral : colors.homeLine,
        opacity: disabled ? 0.5 : 1,
      }]}>
      {icon && <Feather name={icon} size={14} color={fg} />}
      <Text style={{ color: fg, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
    </TouchableOpacity>
  );
}

const CHANGED = '#E0A100';

/** What saving reported: the photo's status, and whether it can be matched again from the new crop. */
export interface CropResult { status: string; canRematch?: boolean }

export function CropModal({ item, onClose, onDone, keepLabel = 'Keep current match', noClean = false, reference = null }: {
  item: CropItem; onClose: () => void; onDone: (result?: CropResult) => void;
  /**
   * Offer "Crop & watermark": the crop is the finished photo with no clean-up (a pin in
   * a clear case, a card worth keeping). Only for a matched photo; it is watermarked on publishing.
   */
  noClean?: boolean;
  /** The Pin & Pop picture, shown beside the photo to compare against. */
  reference?: string | null;
  /** The button that closes after saving without matching again (the batch screen says "Use the same match"). */
  keepLabel?: string;
}) {
  const colors = useColors();
  const api = useAdminFetch();
  const win = useWindowDimensions();
  /** null while loading; `source: false` = the older flow (current photo, box as drawn on it). */
  const [start, setStart] = useState<{ url: string | null; box: Box | null; saved: boolean; source: boolean; rotate: number; shape: CropShape } | null>(null);
  /** Oval: for round and oval pins, so a backing card in the corners never reaches the clean-up (only with `source`). */
  const [shape, setShape] = useState<CropShape>('box');
  /** Straighten: degrees clockwise (only with the first upload, `source`). */
  const [turn, setTurn] = useState(0);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Saved an undecided photo: ask whether to match it again from the new crop. */
  const [saved, setSaved] = useState<CropResult | null>(null);
  const dragStart = useRef<Box | null>(null);
  const drawFrom = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let live = true;
    api(`/items/${item.id}`)
      .then((d: { crop?: CropStart }) => {
        if (!live) return;
        const c = d.crop;
        if (c?.sourceUrl) {
          const b = c.box ? toBox(c.box) : null;
          const r = normTurn(Number(c.rotate) || 0);
          const sh: CropShape = c.shape === 'oval' ? 'oval' : 'box';
          setStart({ url: c.sourceUrl, box: b, saved: !!c.saved && !!b, source: true, rotate: r, shape: sh });
          setBox(b);
          setTurn(r);
          setShape(sh);
        } else setStart({ url: item.originalUrl, box: null, saved: false, source: false, rotate: 0, shape: 'box' });
      })
      .catch(() => { if (live) setStart({ url: item.originalUrl, box: null, saved: false, source: false, rotate: 0, shape: 'box' }); });
    return () => { live = false; };
  }, [api, item.id, item.originalUrl]);

  useEffect(() => {
    if (!start?.url) return;
    Image.getSize(start.url, (w, h) => setNatural({ w, h }), () => setError('Could not load the photo.'));
  }, [start?.url]);

  // Show the (turned) photo at its own aspect ratio, so touch positions map straight to fractions.
  const maxW = Math.min(win.width - 48, 640);
  const maxH = win.height * 0.55;
  const turned = natural ? turnedSize(natural.w, natural.h, turn) : null;
  const scale = turned ? Math.min(maxW / turned.w, maxH / turned.h) : 1;
  const dispW = turned ? turned.w * scale : maxW;
  const dispH = turned ? turned.h * scale : maxW;
  const imgW = natural ? natural.w * scale : maxW;
  const imgH = natural ? natural.h * scale : maxW;
  const turnBy = (d: number) => setTurn((t) => normTurn(t + d));

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const fraction = (e: GestureResponderEvent) => ({
    x: clamp01(e.nativeEvent.locationX / dispW),
    y: clamp01(e.nativeEvent.locationY / dispH),
  });
  const drawTo = (p: { x: number; y: number }) => {
    const a = drawFrom.current;
    if (!a) return;
    setBox({ x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) });
  };

  const turnChanged = turn !== (start?.rotate ?? 0);
  const shapeChanged = shape !== (start?.shape ?? 'box');
  const changed = (!!box && !sameCrop(box, start?.box ?? null)) || turnChanged || shapeChanged;
  const ok = canSaveCrop(box, start?.box ?? null, !!start?.saved && !turnChanged && !shapeChanged);
  // Why Save is off for a box drawn too small (not for a tap that hasn't been dragged yet).
  const tooSmall = !!box && box.w > 0 && box.h > 0 && (box.w < MIN_CROP_SIDE || box.h < MIN_CROP_SIDE);
  // Crop & watermark can keep the crop as it is (only the clean-up is left out).
  const canCropOnly = !!box && box.w >= MIN_CROP_SIDE && box.h >= MIN_CROP_SIDE;

  const submit = async (clean = true) => {
    if (!box || (clean ? !ok : !canCropOnly)) return;
    setBusy(true);
    setError(null);
    try {
      const r = (await api(`/items/${item.id}/crop`, {
        box: fromBox(box),
        // The turn goes only when there is one (or one to take off), so a plain crop is the same request as before.
        ...(start?.source ? {
          on: 'source', ...(turn || start.rotate ? { rotate: turn } : {}), ...(shape === 'oval' || start.shape === 'oval' ? { shape } : {}),
        } : {}),
        ...(clean ? {} : { clean: false }),
      })) as CropResult;
      if (r?.canRematch) { setSaved(r); setBusy(false); return; }
      onDone(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not crop the photo.');
      setBusy(false);
    }
  };

  const matchAgain = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone((await api(`/items/${item.id}/rematch`, {})) as CropResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not match the photo again.');
      setBusy(false);
    }
  };

  const drag = (handle: BoxHandle) => ({
    onStart: () => { dragStart.current = box; },
    onMove: (dx: number, dy: number) => {
      const from = dragStart.current;
      if (from) setBox(adjustBox(from, handle, dx / dispW, dy / dispH, MIN_CROP_SIDE));
    },
  });
  const L = box ? box.x * dispW : 0; const T = box ? box.y * dispH : 0;
  const W = box ? box.w * dispW : 0; const H = box ? box.h * dispH : 0;
  const corner = (handle: BoxHandle, cx: number, cy: number, label: string) => (
    <DragHandle key={handle} label={label} {...drag(handle)}
      style={[styles.handle, { left: cx - 11, top: cy - 11 },
        Platform.OS === 'web' ? ({ cursor: handle === 'tl' || handle === 'br' ? 'nwse-resize' : 'nesw-resize' } as object) : null]} />
  );
  const colour = changed ? CHANGED : colors.homeCoral;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.cropBackdrop}>
        <View style={[styles.cropSheet, { backgroundColor: colors.homeSurface, maxWidth: sheetMaxWidth(reference, win.width) }]}>
          {saved ? (
            <>
              <Text style={[styles.h3, { color: colors.homeInk }]}>Crop saved</Text>
              <Text style={[styles.meta, { color: colors.homeMuted }]}>
                The new crop is what will be cleaned and published. Match the photo again from the new crop? It counts against the daily AI limit.
              </Text>
              {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
              <View style={styles.rowWrap}>
                <Btn label={keepLabel} onPress={() => onDone(saved)} disabled={busy} />
                <Btn primary icon="refresh-cw" label={busy ? 'Matching…' : 'Match from new crop'} onPress={matchAgain} disabled={busy} />
              </View>
            </>
          ) : (<>
          <Text style={[styles.h3, { color: colors.homeInk }]}>{start?.saved ? 'Edit the crop' : 'Crop to the pin'}</Text>
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            {box
              ? 'Drag a corner to resize, or the middle to move it. Drag elsewhere on the photo to draw a new box. Leave out neighbouring pins and the board — only the box is sent to Pixian.'
              : 'Drag a box around just this pin — leave out neighbouring pins and the board. Only the box is sent to Pixian.'}
          </Text>
          <WithReference url={reference}>
          <View style={{ width: dispW, height: dispH, alignSelf: 'center', backgroundColor: turn ? '#ffffff' : colors.homeAqua, overflow: 'hidden' }}>
            {start?.url && natural ? (
              <Image source={{ uri: start.url }} testID="crop-photo"
                style={{ position: 'absolute', width: imgW, height: imgH, left: (dispW - imgW) / 2, top: (dispH - imgH) / 2,
                  transform: [{ rotate: `${turn}deg` }] }} />
            ) : <ActivityIndicator style={{ marginTop: 40 }} color={colors.homeCoral} />}
            {/* Transparent layer on top catches a new box (a browser would otherwise drag the <img> itself). */}
            <View
              testID="crop-surface"
              style={[StyleSheet.absoluteFill, Platform.OS === 'web' ? ({ cursor: 'crosshair', userSelect: 'none' } as object) : null]}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderGrant={(e) => { const p = fraction(e); drawFrom.current = p; setBox({ x: p.x, y: p.y, w: 0, h: 0 }); }}
              onResponderMove={(e) => drawTo(fraction(e))}
            />
            {box && natural && (
              <>
                <DragHandle label="Move the crop" {...drag('move')}
                  style={[{
                    position: 'absolute', left: L, top: T, width: W, height: H, borderRadius: 4,
                    borderWidth: 2, borderColor: colour, backgroundColor: 'rgba(255,255,255,0.15)',
                  }, Platform.OS === 'web' ? ({ cursor: 'move' } as object) : null]} />
                {shape === 'oval' && (
                  // What is kept: everything outside this oval is made white before clean-up.
                  <View testID="crop-oval" pointerEvents="none"
                    style={{ position: 'absolute', left: L, top: T, width: W, height: H, borderRadius: '50%' as unknown as number,
                      borderWidth: 2, borderStyle: 'dashed', borderColor: colour }} />
                )}
                {corner('tl', L, T, 'Drag the top-left corner')}
                {corner('tr', L + W, T, 'Drag the top-right corner')}
                {corner('bl', L, T + H, 'Drag the bottom-left corner')}
                {corner('br', L + W, T + H, 'Drag the bottom-right corner')}
              </>
            )}
          </View>
          </WithReference>
          {start?.source && (
            <View style={styles.rowWrap} testID="crop-shape">
              <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Shape</Text>
              <Btn label="Box" icon="square" primary={shape === 'box'} onPress={() => setShape('box')} disabled={busy} />
              <Btn label="Oval" icon="circle" primary={shape === 'oval'} onPress={() => setShape('oval')} disabled={busy} />
            </View>
          )}
          {shape === 'oval' && (
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              Fit the box to the pin's edge: everything outside the oval is made white before clean-up, so a card behind a round pin is left out.
            </Text>
          )}
          {start?.source && (
            <View style={styles.rowWrap} testID="straighten">
              <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>
                Straighten{turn ? `: ${turn > 0 ? '+' : ''}${turn}°` : ''}
              </Text>
              <Btn label="Turn left 90°" icon="rotate-ccw" onPress={() => turnBy(-90)} disabled={busy || !natural} />
              <Btn label="−5°" onPress={() => turnBy(-5)} disabled={busy || !natural} />
              <Btn label="−1°" onPress={() => turnBy(-1)} disabled={busy || !natural} />
              <Btn label="+1°" onPress={() => turnBy(1)} disabled={busy || !natural} />
              <Btn label="+5°" onPress={() => turnBy(5)} disabled={busy || !natural} />
              <Btn label="Turn right 90°" icon="rotate-cw" onPress={() => turnBy(90)} disabled={busy || !natural} />
              {turn !== 0 && <Btn label="No turn" onPress={() => setTurn(0)} disabled={busy} />}
            </View>
          )}
          {turn !== 0 && (
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              Turn until the pin is level, then tighten the box so the white corners are left out.
            </Text>
          )}
          {tooSmall && (
            <Text style={[styles.meta, { color: colors.homeMuted }]}>The box is too small: make it at least a tenth of the photo each way.</Text>
          )}
          {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            {start?.saved && !changed ? 'This is the crop now. ' : ''}Pixian calls used: {item.pixian_calls}
          </Text>
          {noClean && (
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              Pin in a clear case, or a card worth keeping? Crop &amp; watermark uses the crop as it is, with no clean-up and no Pixian call. Then Publish new crop.
            </Text>
          )}
          <View style={styles.rowWrap}>
            <Btn label="Cancel" onPress={onClose} disabled={busy} />
            {start?.source && (
              <Btn label="Whole photo" icon="maximize" onPress={() => setBox({ x: 0, y: 0, w: 1, h: 1 })} disabled={busy || !natural} />
            )}
            {start?.box && changed && (
              <Btn label="Undo changes" icon="rotate-ccw" onPress={() => { setBox(start.box); setTurn(start.rotate); setShape(start.shape); }} disabled={busy} />
            )}
            {noClean && (
              <Btn icon="droplet" label={busy ? 'Cropping…' : 'Crop & watermark'} accessibilityLabel="Crop and watermark, without clean-up"
                onPress={() => submit(false)} disabled={busy || !canCropOnly} testID="crop-no-clean" />
            )}
            <Btn primary icon="crop" label={busy ? 'Cropping…' : start?.saved ? 'Save crop & clean' : 'Crop & clean'} onPress={() => submit()} disabled={busy || !ok} />
          </View>
          </>)}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  h3: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  cropBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  cropSheet: { borderRadius: radius.lg, padding: 16, gap: 10, maxWidth: 680, width: '100%' },
  handle: { position: 'absolute', width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff', borderWidth: 3, borderColor: CHANGED },
});
