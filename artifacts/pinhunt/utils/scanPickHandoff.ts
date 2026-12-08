/**
 * scanPickHandoff — carries the pin a collector confirmed in the scanner's
 * pick mode (/scan-pick, #988) back to the screen that opened it: the
 * catalogue's search box ("Scan a pin").
 *
 * In memory only. The opener stays mounted under the scanner and listens
 * (subscribeScanPick); a pick goes to the most recent listener, once. With no
 * listener it waits for the next one. Closing the scanner without confirming
 * sends nothing, so the opener stays as it was.
 */

export interface ScanPick {
  id: string;
  title: string;
}

type Listener = (pick: ScanPick) => void;

const listeners: Listener[] = [];
let pending: ScanPick | null = null;

export function setScanPick(pick: ScanPick): void {
  const listener = listeners[listeners.length - 1];
  if (listener) listener(pick);
  else pending = pick;
}

/** Receive picks (and any one waiting) until the returned function is called. */
export function subscribeScanPick(listener: Listener): () => void {
  listeners.push(listener);
  if (pending) {
    const pick = pending;
    pending = null;
    listener(pick);
  }
  return () => {
    const i = listeners.lastIndexOf(listener);
    if (i >= 0) listeners.splice(i, 1);
  };
}
