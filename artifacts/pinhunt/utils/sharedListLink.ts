import { API_BASE } from '@/lib/apiBase';

export type SharedListKind = 'iso' | 'trade';

/**
 * The public web page for a collector's ISO or For Trade list (#147), served
 * by the API server outside /api: <server>/u/<username>/<iso|trade>.
 */
export function sharedListUrl(username: string, list: SharedListKind, apiBase: string = API_BASE): string {
  const origin = apiBase.replace(/\/+$/, '').replace(/\/api$/, '');
  return `${origin}/u/${encodeURIComponent(username.trim().toLowerCase())}/${list}`;
}
