/**
 * PopoverMenu — a small iOS-style pull-down menu anchored to the control that
 * opened it (like the "+" menus in Notes or Files), instead of a full-width
 * bottom sheet. It grows out of the anchor's corner, keeps the screen behind
 * it visible, and closes on any tap outside.
 *
 * Usage: wrap the trigger in a View with a ref, measure it with
 * `measureAnchor(ref)` when tapped, and pass the result as `anchor`.
 */
import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { Feather } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useColors } from '@/hooks/useColors';
import { useReduceMotion } from './Skeleton';

export interface PopoverAnchor { x: number; y: number; width: number; height: number }

export interface PopoverMenuItem {
  key: string;
  label: string;
  /** Optional second line, kept short. */
  sub?: string;
  icon: React.ComponentProps<typeof Feather>['name'];
  onPress: () => void;
  testID?: string;
}

export interface PopoverMenuProps {
  visible: boolean;
  anchor: PopoverAnchor | null;
  items: readonly PopoverMenuItem[];
  onClose: () => void;
  /** Read by screen readers when the menu opens. */
  accessibilityLabel?: string;
  width?: number;
}

/** How long to wait for a measurement before opening the menu unanchored. */
export const MEASURE_TIMEOUT_MS = 120;

/**
 * Measure a trigger's position on screen, for `anchor`. Resolves null (the
 * menu then opens at the top right) when there is nothing to measure or the
 * measurement doesn't come back in time, so a tap always opens the menu.
 */
export function measureAnchor(ref: React.RefObject<View | null>): Promise<PopoverAnchor | null> {
  return new Promise(resolve => {
    const node = ref.current;
    if (!node || typeof node.measureInWindow !== 'function') return resolve(null);
    const timer = setTimeout(() => resolve(null), MEASURE_TIMEOUT_MS);
    node.measureInWindow((x, y, width, height) => {
      clearTimeout(timer);
      resolve(Number.isFinite(x) && Number.isFinite(y) ? { x, y, width, height } : null);
    });
  });
}

const EDGE = 12;
const GAP = 6;

export function PopoverMenu({ visible, anchor, items, onClose, accessibilityLabel, width = 260 }: PopoverMenuProps) {
  const colors = useColors();
  const { width: screenW } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) { progress.setValue(0); return; }
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (reduceMotion) { progress.setValue(1); return; }
    Animated.spring(progress, { toValue: 1, useNativeDriver: Platform.OS !== 'web', damping: 18, stiffness: 260, mass: 0.7 }).start();
  }, [visible, reduceMotion, progress]);

  const close = () => {
    if (reduceMotion) return onClose();
    Animated.timing(progress, { toValue: 0, duration: 120, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== 'web' })
      .start(() => onClose());
  };

  // Right-align to the anchor's right edge (menus open from top-right buttons),
  // clamped to the screen.
  const a = anchor ?? { x: screenW - EDGE - 44, y: 60, width: 44, height: 44 };
  const left = Math.max(EDGE, Math.min(a.x + a.width - width, screenW - width - EDGE));
  const top = a.y + a.height + GAP;

  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] });
  const isDark = colors.homeSurface !== '#FFFFFF';
  const useBlur = Platform.OS === 'ios';

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: isDark ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.08)' }]}
        onPress={close}
        accessible={false}
        importantForAccessibility="no"
        testID="popover-backdrop"
      />
      <Animated.View
        accessibilityViewIsModal
        accessibilityLabel={accessibilityLabel}
        style={[
          styles.menu,
          {
            top,
            left,
            width,
            opacity: progress,
            transformOrigin: 'top right',
            transform: [{ scale }],
          },
        ]}
      >
        <View style={[styles.clip, { borderColor: colors.homeLine, backgroundColor: useBlur ? 'transparent' : colors.homeSurface }]}>
        {useBlur ? (
          <BlurView
            intensity={80}
            tint={isDark ? 'systemThickMaterialDark' : 'systemThickMaterialLight'}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {items.map((item, i) => (
          <Pressable
            key={item.key}
            testID={item.testID}
            accessibilityRole="menuitem"
            accessibilityLabel={item.sub ? `${item.label}. ${item.sub}` : item.label}
            onPress={() => {
              onClose();
              // Let the menu's Modal go before the next screen or sheet opens (iOS
              // won't present a second modal while one is still dismissing).
              setTimeout(item.onPress, Platform.OS === 'ios' ? 250 : 0);
            }}
            style={({ pressed }) => [
              styles.row,
              i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.homeLine },
              pressed && { backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)' },
            ]}
          >
            <View style={styles.labels}>
              <Text style={[styles.label, { color: colors.homeInk }]} numberOfLines={1}>{item.label}</Text>
              {item.sub ? (
                <Text style={[styles.sub, { color: colors.homeMuted }]} numberOfLines={2}>{item.sub}</Text>
              ) : null}
            </View>
            <Feather name={item.icon} size={20} color={colors.homeInk} />
          </Pressable>
        ))}
        </View>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  menu: {
    position: 'absolute',
    borderRadius: 14,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12,
  },
  // Inner layer clips the blur and rows to the corners; the outer keeps the shadow.
  clip: { borderRadius: 14, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 10 },
  labels: { flex: 1 },
  label: { fontSize: 16, fontFamily: 'Inter_500Medium' },
  sub: { fontSize: 12, fontFamily: 'Inter_400Regular', marginTop: 1 },
});
