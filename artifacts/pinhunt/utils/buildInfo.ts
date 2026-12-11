/**
 * The "which version am I running?" lines on About (#286): app version, and
 * for builds with EAS Update, which over-the-air update is running, on which
 * channel and native runtime. Pure, so it is easy to test; About passes in
 * the live values from expo-constants and expo-updates.
 */
import { formatDate, type HomeMarket } from './format';
export interface BuildInfoInput {
  version: string;
  /** expo-updates is active (false in Expo Go, dev and web). */
  updatesEnabled: boolean;
  /** Running the JS bundled into the build rather than a downloaded update. */
  isEmbeddedLaunch: boolean;
  updateId: string | null;
  channel: string | null;
  runtimeVersion: string | null;
  createdAt: Date | null;
}

const short = (id: string) => id.replace(/-/g, '').slice(0, 7);

function when(d: Date, market: HomeMarket): string {
  // Build times are given in UK time for everyone.
  const date = formatDate(d, 'medium', { market, timeZone: 'Europe/London' });
  const time = formatDate(d, 'time', { market, timeZone: 'Europe/London' });
  return `${date}, ${time}`;
}

export function buildInfoLines(info: BuildInfoInput, market: HomeMarket): string[] {
  const lines = [`Version ${info.version}`];
  if (!info.updatesEnabled) {
    lines.push('Development build (no over-the-air updates)');
    return lines;
  }
  if (info.isEmbeddedLaunch || !info.updateId) {
    lines.push('Update: none yet (running the installed build)');
  } else {
    lines.push(`Update ${short(info.updateId)}${info.createdAt ? ` · published ${when(info.createdAt, market)}` : ''}`);
  }
  const channel = info.channel ? `Channel ${info.channel}` : null;
  const runtime = info.runtimeVersion ? `runtime ${info.runtimeVersion.slice(0, 7)}` : null;
  if (channel || runtime) lines.push([channel, runtime].filter(Boolean).join(' · '));
  return lines;
}

/**
 * Subject for the "Contact us / Report a problem" email (#941): the app
 * version, plus which over-the-air update is running when there is one, so a
 * report says what the collector was using.
 */
export function supportSubject(
  info: Pick<BuildInfoInput, 'version' | 'updatesEnabled' | 'isEmbeddedLaunch' | 'updateId'>,
): string {
  const update = info.updatesEnabled && !info.isEmbeddedLaunch && info.updateId ? `, update ${short(info.updateId)}` : '';
  return `PinHunt support (version ${info.version}${update})`;
}
