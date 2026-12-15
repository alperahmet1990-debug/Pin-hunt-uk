/**
 * Add back brush (Admin → eBay Seller Photos → Add back what was cut).
 *
 * For a clean-up that is good except for one part Pixian cut away, such as a
 * black hat on a black card: the admin paints over that part on Pixian's
 * clean-up, and the server brings it back from the photo, lined up with the
 * clean-up (GET/POST /admin/bulk-images/items/:id/addback). Remove whitens
 * leftovers. No Pixian call. The result is a new cleaned photo: the pin keeps
 * its live photo until "Publish new crop", and "Back to Pixian's clean-up"
 * undoes it.
 *
 * The photo is shown faintly over the clean-up, so what was cut can be seen to
 * paint it. Strokes apply in order, as on the server: the last stroke over a
 * spot decides whether it shows the photo (Add back) or white (Remove).
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions,
  type GestureResponderEvent,
} from 'react-native';
import Svg, { Circle, Defs, Image as SvgImage, Mask, Path, Rect } from 'react-native-svg';
import { useColors } from '@/hooks/useColors';
import { useAdminFetch } from '@/components/admin/BulkCropModal';
import { WithReference, sheetMaxWidth } from '@/components/admin/ReferencePane';
import { BRUSHES, Chip, addPoint, eraseStyles as styles, strokePath } from '@/components/admin/EraseModal';
import { shapeStroke, strokeFor, type KeepShape, type KeepStroke, type KeepTool } from '@/components/admin/KeepModal';

const TOOLS: Array<[KeepTool, string]> = [['paint', 'Add back'], ['unpaint', 'Remove leftovers'], ['shape', 'Shape'], ['outline', 'Outline']];
const SHAPES: Array<[KeepShape, string]> = [['square', 'Square'], ['circle', 'Circle'], ['oval', 'Oval']];

interface Loaded { cleanedUrl: string | null; behindUrl: string | null; erased: boolean }

export function AddBackModal({ itemId, onClose, onDone, reference = null }: {
  itemId: string; onClose: () => void;
  /** The Pin & Pop picture, shown beside the clean-up to compare against. */
  reference?: string | null;
  /** After saving (or going back to Pixian's clean-up): the photo now waits to be published again. */
  onDone: (result: { added: boolean }) => void;
}) {
  const colors = useColors();
  const api = useAdminFetch();
  const win = useWindowDimensions();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [strokes, setStrokes] = useState<KeepStroke[]>([]);
  const [drawing, setDrawing] = useState<KeepStroke | null>(null);
  const [tool, setTool] = useState<KeepTool>('paint');
  const [shapeKind, setShapeKind] = useState<KeepShape>('oval');
  const [brush, setBrush] = useState(BRUSHES[1][1]);
  const [ghost, setGhost] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<KeepStroke | null>(null);
  const start = useRef<[number, number] | null>(null);

  useEffect(() => {
    let live = true;
    api(`/items/${itemId}/addback`)
      .then((d: Partial<Loaded>) => {
        if (live) setLoaded({ cleanedUrl: d.cleanedUrl ?? null, behindUrl: d.behindUrl ?? null, erased: !!d.erased });
      })
      .catch((e: unknown) => {
        if (live) { setLoaded({ cleanedUrl: null, behindUrl: null, erased: false }); setError(e instanceof Error ? e.message : 'Could not load the clean-up.'); }
      });
    return () => { live = false; };
  }, [api, itemId]);

  useEffect(() => {
    if (!loaded?.cleanedUrl) return;
    Image.getSize(loaded.cleanedUrl, (w, h) => setNatural({ w, h }), () => setError('Could not load the clean-up.'));
  }, [loaded?.cleanedUrl]);

  const ready = !!(loaded?.cleanedUrl && loaded.behindUrl && natural);
  const maxW = Math.min(win.width - 48, 640);
  const maxH = win.height * 0.55;
  const scale = natural ? Math.min(maxW / natural.w, maxH / natural.h) : 1;
  const W = natural ? natural.w * scale : maxW;
  const H = natural ? natural.h * scale : maxW;
  const side = Math.min(W, H);

  const at = (e: GestureResponderEvent): [number, number] => [
    Math.max(0, Math.min(1, e.nativeEvent.locationX / W)),
    Math.max(0, Math.min(1, e.nativeEvent.locationY / H)),
  ];
  const begin = (e: GestureResponderEvent) => {
    if (tool === 'shape') { start.current = at(e); current.current = null; setDrawing(null); return; }
    current.current = strokeFor(tool, brush, addPoint([], at(e)));
    setDrawing(current.current);
  };
  const move = (e: GestureResponderEvent) => {
    if (start.current) {
      current.current = shapeStroke(shapeKind, start.current, at(e), W, H);
      setDrawing(current.current);
      return;
    }
    const s = current.current;
    if (!s) return;
    const points = addPoint(s.points, at(e));
    if (points === s.points) return;
    current.current = { ...s, points };
    setDrawing(current.current);
  };
  const end = () => {
    const s = current.current;
    current.current = null;
    start.current = null;
    setDrawing(null);
    if (s && !(s.fill && s.points.length < 3)) setStrokes((all) => [...all, s]);
  };

  const send = async (path: string, body: object, added: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/items/${itemId}/${path}`, body);
      onDone({ added });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
      setBusy(false);
    }
  };

  const shown = drawing && !drawing.fill ? [...strokes, drawing] : strokes;
  // Two masks, strokes in order: the photo shows where the last stroke added, white where it removed.
  const shape = (show: 'add' | 'cut') => (s: KeepStroke, i: number) => {
    const c = (show === 'cut') === !!s.cut ? '#ffffff' : '#000000';
    if (s.points.length === 1) return <Circle key={i} cx={s.points[0][0] * W} cy={s.points[0][1] * H} r={s.r * side} fill={c} />;
    const d = strokePath(s.points, W, H);
    return (
      <React.Fragment key={i}>
        {s.fill && s.points.length >= 3 && <Path d={`${d}Z`} fill={c} />}
        <Path d={d} stroke={c} strokeWidth={s.r * 2 * side} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </React.Fragment>
    );
  };
  const mask = (id: string, show: 'add' | 'cut') => (
    <Mask id={id} x="0" y="0" width={W} height={H} maskUnits="userSpaceOnUse">
      <Rect x="0" y="0" width={W} height={H} fill="#000000" />
      {shown.map(shape(show))}
    </Mask>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <ScrollView contentContainerStyle={styles.scroll} style={{ width: '100%' }}>
          <View style={[styles.sheet, { backgroundColor: colors.homeSurface, maxWidth: sheetMaxWidth(reference, win.width) }]} testID="addback-modal">
            <Text style={[styles.h3, { color: colors.homeInk }]}>Add back what was cut</Text>
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              For a clean-up that is right except for a part it cut away (a black hat on a black card). The photo shows faintly: Add back over the missing part to bring it back from the photo, or drag a Shape round it. Remove leftovers whitens bits of card. No new Pixian clean-up is run.
            </Text>
            <WithReference url={reference}>
            <View style={{ width: W, height: H, alignSelf: 'center', backgroundColor: '#ffffff', borderWidth: 1, borderColor: colors.homeLine }}>
              {ready ? (
                <Image source={{ uri: loaded!.cleanedUrl! }} style={{ width: W, height: H }} testID="addback-cleaned" accessibilityLabel="Pixian's clean-up" />
              ) : loaded && !loaded.cleanedUrl ? (
                <Text style={[styles.meta, { color: colors.homeMuted, padding: 16 }]}>{error ?? "This clean-up couldn't be loaded."}</Text>
              ) : <ActivityIndicator style={{ marginTop: 40 }} color={colors.homeCoral} />}
              {ready && (
                <Svg width={W} height={H} style={StyleSheet.absoluteFill} pointerEvents="none" testID="addback-preview">
                  <Defs>
                    {mask(`addback-add-${itemId}`, 'add')}
                    {mask(`addback-cut-${itemId}`, 'cut')}
                  </Defs>
                  {ghost && <SvgImage href={loaded!.behindUrl!} x="0" y="0" width={W} height={H} opacity={0.35} preserveAspectRatio="none" />}
                  <SvgImage href={loaded!.behindUrl!} x="0" y="0" width={W} height={H} preserveAspectRatio="none" mask={`url(#addback-add-${itemId})`} />
                  <Rect x="0" y="0" width={W} height={H} fill="#ffffff" mask={`url(#addback-cut-${itemId})`} />
                  {drawing?.fill && (
                    <Path d={`${strokePath(drawing.points, W, H)}${tool === 'shape' ? 'Z' : ''}`} stroke={colors.homeCoral} strokeWidth={2}
                      strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  )}
                </Svg>
              )}
              <View testID="addback-surface"
                style={[StyleSheet.absoluteFill, Platform.OS === 'web' ? ({ cursor: 'crosshair', userSelect: 'none', touchAction: 'none' } as object) : null]}
                onStartShouldSetResponder={() => ready && !busy}
                onMoveShouldSetResponder={() => ready && !busy}
                onResponderGrant={begin}
                onResponderMove={move}
                onResponderRelease={end}
                onResponderTerminate={end} />
            </View>
            </WithReference>

            <View style={styles.row} testID="addback-tool">
              <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Tool</Text>
              {TOOLS.map(([t, label]) => <Chip key={t} label={label} on={tool === t} onPress={() => setTool(t)} />)}
            </View>
            {tool === 'shape' && (
              <View style={styles.row} testID="addback-shape">
                <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Shape</Text>
                {SHAPES.map(([k, label]) => <Chip key={k} label={label} on={shapeKind === k} onPress={() => setShapeKind(k)} />)}
              </View>
            )}
            {(tool === 'paint' || tool === 'unpaint') && (
              <View style={styles.row} testID="addback-brush">
                <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Brush</Text>
                {BRUSHES.map(([label, r]) => <Chip key={label} label={label} on={brush === r} onPress={() => setBrush(r)} />)}
              </View>
            )}
            <View style={styles.row}>
              <Chip label={ghost ? 'Hide the photo' : 'Show the photo faintly'} icon={ghost ? 'eye-off' : 'eye'} onPress={() => setGhost((g) => !g)} />
            </View>
            {error && loaded?.cleanedUrl && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
            <View style={styles.row}>
              <Chip label="Cancel" onPress={onClose} disabled={busy} />
              <Chip label="Undo stroke" icon="corner-up-left" onPress={() => setStrokes((s) => s.slice(0, -1))} disabled={busy || !strokes.length} />
              <Chip label="Clear" onPress={() => setStrokes([])} disabled={busy || !strokes.length} />
              {loaded?.erased && (
                <Chip label="Back to Pixian's clean-up" icon="rotate-ccw" onPress={() => send('erase', { restore: true }, false)} disabled={busy} />
              )}
              <Chip primary label={busy ? 'Saving…' : 'Save'} icon="check" disabled={busy || !ready || !strokes.length}
                onPress={() => send('addback', { strokes }, true)} />
            </View>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}
