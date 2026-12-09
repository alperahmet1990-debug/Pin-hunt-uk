/**
 * Expo push service (#34): send messages and read receipts.
 * https://docs.expo.dev/push-notifications/sending-notifications/
 *
 * EXPO_ACCESS_TOKEN is optional (only needed if "enhanced push security" is
 * turned on for the Expo project). Never logged.
 */
export const EXPO_SEND_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
/** Expo accepts at most 100 messages, or 1000 receipt ids, per request. */
export const SEND_CHUNK = 100;
export const RECEIPT_CHUNK = 1000;
const TIMEOUT_MS = 15_000;

/** An Expo push token, e.g. ExponentPushToken[xxxxxxxx]. */
export const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,180}\]$/;

export interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sound: "default";
  priority: "high";
  channelId: "default";
}

export type ExpoTicket =
  | { status: "ok"; id: string }
  | { status: "error"; message?: string; details?: { error?: string } };

export type ExpoReceipt =
  | { status: "ok" }
  | { status: "error"; message?: string; details?: { error?: string } };

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

function headers(env: NodeJS.ProcessEnv): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (env.EXPO_ACCESS_TOKEN) h.Authorization = `Bearer ${env.EXPO_ACCESS_TOKEN}`;
  return h;
}

async function post(fetchFn: FetchLike, url: string, body: unknown, env: NodeJS.ProcessEnv): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { method: "POST", headers: headers(env), body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw new Error(`Expo push service answered ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** One ticket per message, in order. Throws if Expo can't be reached or answers with an error status. */
export async function sendExpoMessages(
  messages: ExpoMessage[],
  fetchFn: FetchLike = fetch as unknown as FetchLike,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ExpoTicket[]> {
  const tickets: ExpoTicket[] = [];
  for (let i = 0; i < messages.length; i += SEND_CHUNK) {
    const chunk = messages.slice(i, i + SEND_CHUNK);
    const json = (await post(fetchFn, EXPO_SEND_URL, chunk, env)) as { data?: unknown };
    const data = Array.isArray(json?.data) ? (json.data as ExpoTicket[]) : [];
    if (data.length !== chunk.length) throw new Error("Expo push service returned an unexpected answer");
    tickets.push(...data);
  }
  return tickets;
}

export async function getExpoReceipts(
  ids: string[],
  fetchFn: FetchLike = fetch as unknown as FetchLike,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, ExpoReceipt>> {
  const out: Record<string, ExpoReceipt> = {};
  for (let i = 0; i < ids.length; i += RECEIPT_CHUNK) {
    const json = (await post(fetchFn, EXPO_RECEIPTS_URL, { ids: ids.slice(i, i + RECEIPT_CHUNK) }, env)) as { data?: unknown };
    if (json?.data && typeof json.data === "object") Object.assign(out, json.data as Record<string, ExpoReceipt>);
  }
  return out;
}

/** The token is no longer valid (app uninstalled, notifications reset): remove it. */
export const isDeadToken = (r: ExpoTicket | ExpoReceipt) => r.status === "error" && r.details?.error === "DeviceNotRegistered";
