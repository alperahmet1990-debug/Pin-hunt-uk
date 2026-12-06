/**
 * Polka dots for a colour theme's "Find a pin" card: staggered dots,
 * like a dress print, full strength in the top-right corner and fading out
 * towards the bottom-left, where the card's icon and words sit, so the words
 * never sit on a dot.
 *
 * Each dot gets its own opacity (no SVG mask, which not every platform
 * draws). Fills its parent and clips to `radius`, so the parent keeps its
 * own shadow (a parent with `overflow: 'hidden'` loses its shadow on iOS).
 * Decoration only: hidden from screen readers, and touches pass through.
 */
import React, { useMemo, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

const TILE = 30;
const DOT = 5.5;

/**
 * How strong a dot at (x, y) is, as fractions of the card's width and height:
 * 1 in the top-right corner, 0 across the bottom-left half.
 */
export function dotOpacity(x: number, y: number) {
  const t = x + (1 - y); // 0 bottom-left … 2 top-right
  return Math.max(0, Math.min(1, (t - 1.25) / 0.45));
}

export function polkaDotGrid(width: number, height: number) {
  const dots: Array<{ cx: number; cy: number; opacity: number }> = [];
  for (let row = 0; row * (TILE / 2) < height + DOT; row++) {
    const cy = TILE / 4 + row * (TILE / 2);
    const offset = row % 2 ? TILE / 2 : 0;
    for (let cx = TILE / 4 + offset; cx < width + DOT; cx += TILE) {
      const opacity = dotOpacity(cx / width, cy / height);
      if (opacity > 0) dots.push({ cx, cy, opacity });
    }
  }
  return dots;
}

export function PolkaDots({ color, radius }: { color: string; radius: number }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.width || height !== size.height) setSize({ width, height });
  };
  const dots = useMemo(() => (size.width ? polkaDotGrid(size.width, size.height) : []), [size]);
  return (
    <View
      testID="polka-dots"
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      onLayout={onLayout}
      style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]}
    >
      {size.width > 0 && (
        <Svg width={size.width} height={size.height}>
          {dots.map(d => <Circle key={`${d.cx}-${d.cy}`} cx={d.cx} cy={d.cy} r={DOT} fill={color} opacity={d.opacity} />)}
        </Svg>
      )}
    </View>
  );
}
