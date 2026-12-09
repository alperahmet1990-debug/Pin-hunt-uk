/**
 * Bulk Image Matcher: "Crop to the pin". Shared by the batch screen
 * (app/admin/bulk-images/[batchId].tsx) and Published photos
 * (app/admin/bulk-images/published.tsx); kept out of the route files so
 * expo-router never treats a route module as a library.
 *
 * Drag a box around the pin. Only that part of the photo is sent to Pixian,
 * so neighbouring pins on a board aren't kept in the cleaned result.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View,
  type GestureResponderEvent,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';

export interface CropItem {
  id: string;
  originalUrl: string | null;
  pixian_calls: number;
}

function useCropRequest() {
  const { session } = useAuth();
  const token = session?.access_token;
  return useCallback(async (itemId: string, box: number[]) => {
    const res = await fetch(`${API_BASE}/admin/bulk-images/items/${itemId}/crop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ box }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  }, [token]);
}

function Btn({ label, onPress, primary, disabled, icon }: {
  label: string; onPress: () => void; primary?: boolean; disabled?: boolean;
  icon?: React.ComponentProps<typeof Feather>['name'];
}) {
  const colors = useColors();
  const fg = primary ? colors.homeSurface : colors.homeInk;
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled}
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

export function CropModal({ item, onClose, onDone }: { item: CropItem; onClose: () => void; onDone: () => void }) {
  const colors = useColors();
  const crop = useCropRequest();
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
      await crop(item.id, box);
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
            <Btn primary icon="crop" label={busy ? 'Cropping…' : 'Crop & clean'} onPress={submit} disabled={busy || !bigEnough} />
          </View>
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
  cropRect: { position: 'absolute', borderWidth: 2, backgroundColor: 'rgba(255,255,255,0.15)' },
});
