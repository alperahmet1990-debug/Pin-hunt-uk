import { useSyncExternalStore } from 'react';

/** How often relative times ("just now", "5m ago") move on. */
export const NOW_STEP_MS = 30_000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let current = 0;

const read = () => Math.floor(Date.now() / NOW_STEP_MS) * NOW_STEP_MS;

function tick() {
  const next = read();
  if (next === current) return;
  current = next;
  listeners.forEach(l => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    current = read();
    timer = setInterval(tick, NOW_STEP_MS / 3);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** For tests. */
export function isNowTickingForTests(): boolean {
  return timer !== null;
}

// Idle (no timer running): read the clock, rounded so repeated reads in one render agree.
const snapshot = () => (timer ? current : read());

/**
 * The current time for render, in steps of 30 seconds. Use it for anything
 * shown relative to now: `timeAgo(iso, market, now)`.
 *
 * React Compiler caches a component's results until its inputs change.
 * Date.now() read during render isn't an input, so "just now" would stay
 * "just now". With the time from this hook as an input, labels move on while
 * the screen is open. One shared timer runs while anything is subscribed.
 * `__tests__/compilerSafety.test.js` checks render code uses it.
 */
export function useNow(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
