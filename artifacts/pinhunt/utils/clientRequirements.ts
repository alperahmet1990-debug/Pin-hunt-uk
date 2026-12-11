/**
 * Pure rules for the update-required gate (#1099). The server row comes from
 * get_client_requirements (migration 118).
 */
export interface ClientRequirements {
  minApiLevel: number;
  message: string | null;
  storeUrl: string | null;
}

export const DEFAULT_UPDATE_MESSAGE =
  'This version of PinHunt is out of date. Update to keep your collection and trades in sync.';

/** Reads one RPC row defensively; anything unexpected means "no requirement". */
export function parseRequirements(data: unknown): ClientRequirements | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const level = typeof r.min_api_level === 'number' ? r.min_api_level : Number(r.min_api_level);
  if (!Number.isInteger(level) || level < 1) return null;
  const storeUrl = typeof r.store_url === 'string' && r.store_url.startsWith('https://') ? r.store_url : null;
  const message = typeof r.message === 'string' && r.message.trim() ? r.message.trim() : null;
  return { minApiLevel: level, message, storeUrl };
}

/** True only for a known requirement above this build's level. */
export function needsUpdate(clientLevel: number, req: ClientRequirements | null): boolean {
  return req !== null && req.minApiLevel > clientLevel;
}

/** Shown when neither an over-the-air update nor the store link worked. */
export function noUpdateMessage(platform: string): string {
  const store = platform === 'android' ? 'Google Play' : 'the App Store';
  return `No update could be downloaded yet. Check your connection and try again, or update PinHunt from ${store}.`;
}
