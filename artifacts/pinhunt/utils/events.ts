import type { CommunityPost, PinEvent } from '@workspace/pin-repository';
import type { PinHuntEvent } from '@/types/event';
import { formatDayMonth, type HomeMarket } from './format';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Mirrors the "posted Xh ago" convention already used across Community/Home. */
export function timeAgo(value: string, now: number): string {
  const minutes = Math.floor((now - new Date(value).getTime()) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

/** Renders a compact day/month pair for the date pill — collapses same-month
 * ranges ("03–04", "OCT") since that covers today's seed data; a genuine
 * cross-month range falls back to a longer day string in the same slot. */
export function formatEventDateParts(event: Pick<PinHuntEvent, 'eventDate' | 'endDate'>, market: HomeMarket): { day: string; month: string } {
  const { day, month } = formatDayMonth(new Date(`${event.eventDate}T00:00:00`), market);
  if (!event.endDate) return { day, month };
  const { day: endDay, month: endMonth } = formatDayMonth(new Date(`${event.endDate}T00:00:00`), market);
  if (endMonth === month) return { day: `${day}–${endDay}`, month };
  return { day: `${day} ${month} – ${endDay}`, month: endMonth };
}

const COUNTRY_FLAGS: Record<string, string> = {
  France: '🇫🇷',
  UK: '🇬🇧',
  'United Kingdom': '🇬🇧',
  USA: '🇺🇸',
};

export function countryFlag(country?: string): string {
  return country ? (COUNTRY_FLAGS[country] ?? '') : '';
}

/** A community "Event"-type post has no structured event date/location fields
 * yet (see types.ts CommunityPost) — this maps what it does have onto the
 * shared PinHuntEvent shape so it can render in the same carousel as curated
 * events, without inventing a schedule it doesn't have. */
export function communityPostToEvent(post: CommunityPost): PinHuntEvent {
  const firstLine = post.body.split('\n')[0]?.trim() || 'Community event';
  return {
    id: `community-${post.id}`,
    title: firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine,
    description: post.body,
    eventDate: post.createdAt.slice(0, 10),
    location: post.locationText || undefined,
    eventType: 'Community Post',
    badgeLabel: 'COMMUNITY',
    sourceType: 'community',
    image: post.photos[0] ? { uri: post.photos[0] } : undefined,
    hasScheduledDate: false,
    createdAt: post.createdAt,
    // No sourceUrl — Home opens the post itself for these.
  };
}

/** An admin-managed event (#613, Admin → Events) in the shape the cards render. */
export function pinEventToEvent(event: PinEvent): PinHuntEvent {
  return {
    id: `event-${event.id}`,
    title: event.title,
    description: event.description,
    eventDate: event.eventDate,
    endDate: event.endDate ?? undefined,
    time: event.time ?? undefined,
    location: event.location ?? undefined,
    country: event.country ?? undefined,
    eventType: event.eventType,
    badgeLabel: event.badgeLabel,
    sourceType: 'admin',
    sourceName: event.sourceName ?? undefined,
    sourceUrl: event.sourceUrl ?? undefined,
    featured: event.featured || undefined,
    hasScheduledDate: true,
    rumour: event.rumour || undefined,
    whenText: event.whenText ?? undefined,
    createdAt: event.createdAt,
  };
}

/** Community Event posts have no event date, so they age out by when they were posted. */
export const COMMUNITY_EVENT_MAX_AGE_DAYS = 30;

/** Upcoming-first ordering: featured pinned to the front, then dated events
 * chronologically, then rumours, then undated community posts newest first
 * (#697 — community posts must not crowd out the curated events).
 * Events with a real schedule (hasScheduledDate) that have already fully
 * elapsed (endDate ?? eventDate < today) are dropped, and so are community
 * posts older than COMMUNITY_EVENT_MAX_AGE_DAYS. */
export function selectUpcomingEvents(events: PinHuntEvent[], now: number = Date.now()): PinHuntEvent[] {
  const today = new Date(now).toISOString().slice(0, 10);
  const cutoff = now - COMMUNITY_EVENT_MAX_AGE_DAYS * 86400000;
  const isUndatedCommunity = (e: PinHuntEvent) => e.sourceType === 'community' && !e.hasScheduledDate;
  const rank = (e: PinHuntEvent) => (isUndatedCommunity(e) ? 2 : e.rumour ? 1 : 0);
  return events
    .filter(event => {
      if (isUndatedCommunity(event)) return new Date(event.createdAt).getTime() >= cutoff;
      return !event.hasScheduledDate || (event.endDate ?? event.eventDate) >= today;
    })
    .sort((a, b) => {
      if (!!a.featured !== !!b.featured) return a.featured ? -1 : 1;
      // Dated events, then rumours (#352), then community posts.
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (rank(a) === 2) return b.createdAt.localeCompare(a.createdAt);
      return a.eventDate.localeCompare(b.eventDate);
    });
}

export interface EventGroup {
  title: string;
  events: PinHuntEvent[];
}

/**
 * The "Events" page (#382): upcoming events grouped by when they
 * are. Community event posts have no structured date, so they get their own
 * group, as do rumoured events without a confirmed date. Empty groups are
 * left out. Expects selectUpcomingEvents' order.
 */
export function groupEventsByWhen(events: PinHuntEvent[], today: Date = new Date()): EventGroup[] {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const todayIso = iso(today);
  const weekEnd = new Date(today);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const monthEnd = new Date(today);
  monthEnd.setDate(monthEnd.getDate() + 31);
  const groups: Record<string, PinHuntEvent[]> = {
    'This week': [], 'This month': [], Later: [], 'Date to be confirmed': [], 'From the community': [],
  };
  for (const event of events) {
    if (event.sourceType === 'community' && !event.hasScheduledDate) groups['From the community'].push(event);
    else if (event.rumour || !event.hasScheduledDate) groups['Date to be confirmed'].push(event);
    else {
      // A multi-day event that started already but hasn't ended counts as this week.
      const start = event.eventDate < todayIso ? todayIso : event.eventDate;
      if (start <= iso(weekEnd)) groups['This week'].push(event);
      else if (start <= iso(monthEnd)) groups['This month'].push(event);
      else groups.Later.push(event);
    }
  }
  return Object.entries(groups)
    .filter(([, list]) => list.length > 0)
    .map(([title, list]) => ({ title, events: list }));
}
