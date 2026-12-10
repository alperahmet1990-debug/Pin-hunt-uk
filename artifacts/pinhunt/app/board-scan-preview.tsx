/**
 * Board scan mock-ups (LW-B02, #922). Demo mode only, with made-up pins: the
 * live screens are app/board-scan/*. Both draw the same components
 * (components/boardScan/BoardScanViews.tsx). `?state=` picks the screen:
 * results (default) | progress | error | limit.
 */
import React, { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { isDemoMode } from '@/lib/demoMode';
import { FeatureOffRedirect } from '@/components/FeatureOffRedirect';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { BoardFailureView, BoardProgress, BoardResults } from '@/components/boardScan/BoardScanViews';
import { boardFailure, BoardScanError, type BoardAddStatus } from '@/utils/boardScan';

type PreviewState = 'results' | 'progress' | 'error' | 'limit';

const HAS_PHOTO = [
  { key: 'a', name: 'Cinderella Castle Fireworks', set: 'Castle Series' },
  { key: 'b', name: 'Stitch Pirate', set: 'Stitch Crashes' },
  { key: 'c', name: 'Minnie Bow Mystery', set: 'Bow Collection' },
  { key: 'd', name: 'Figaro Cheeky', set: 'Cheeky Cats' },
];
const NEEDS_PHOTO = [
  { key: 'e', name: 'Haunted Mansion Hitchhiker', set: 'Halloween Paris' },
  { key: 'f', name: 'Donald Duck Parade', set: 'Parade Series' },
];
const NOT_SURE = [{
  key: 'g', cropUrl: null,
  guesses: ['Mickey Balloon Cluster', 'Mickey Balloon Red', 'Mickey Party Hat'].map((label) => ({ pinId: label, label })),
}];

function Results() {
  const [selected, setSelected] = useState<string[]>(['a', 'b', 'c', 'd']);
  const [status, setStatus] = useState<BoardAddStatus>('owned');
  const [sent, setSent] = useState<string[]>([]);
  const toggle = (key: string) => setSelected((s) => (s.includes(key) ? s.filter((x) => x !== key) : [...s, key]));
  return (
    <BoardResults
      matched={HAS_PHOTO.map((p) => ({ ...p, imageUrl: null, selected: selected.includes(p.key) }))}
      needsPhoto={NEEDS_PHOTO.map((p) => ({ ...p, imageUrl: null, selected: selected.includes(p.key), sent: sent.includes(p.key), sending: false }))}
      notSure={NOT_SURE}
      status={status}
      onStatus={setStatus}
      onToggle={toggle}
      onSend={(key) => setSent((s) => [...s, key])}
      onPick={() => {}}
      onNone={() => {}}
      onAdd={() => {}}
    />
  );
}

export default function BoardScanPreview() {
  const { state } = useLocalSearchParams<{ state?: string }>();
  if (!isDemoMode) return <FeatureOffRedirect />;
  const s = (['results', 'progress', 'error', 'limit'] as PreviewState[]).includes(state as PreviewState) ? (state as PreviewState) : 'results';
  // The stack header already covers the top safe area. On results the sticky
  // bar pads for the bottom itself, so nothing sits below it.
  return (
    <ScreenContainer edges={{ top: false, bottom: s !== 'results' }}>
      {s === 'results' && <Results />}
      {s === 'progress' && <BoardProgress imageUrl={null} found={12} checked={5} onLeave={() => {}} />}
      {s === 'error' && (
        <BoardFailureView failure={boardFailure(new Error('demo'))} onRetry={() => {}} secondary={{ label: 'Choose another photo', icon: 'image', onPress: () => {} }} />
      )}
      {s === 'limit' && (
        <BoardFailureView
          failure={boardFailure(new BoardScanError('limit', 429, 'daily_board_cap'))}
          secondary={{ label: 'Scan a single pin', icon: 'camera', onPress: () => {} }}
        />
      )}
    </ScreenContainer>
  );
}
