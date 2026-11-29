import { EVENTS } from '@/mock-data/events';

// The curated Home events (#352) are typed in by hand and drop off once
// they're over. This fails when every one has passed, so the list gets
// topped up before Home runs out of events again.
describe('curated Home events', () => {
  it('still has at least one event to come (top up mock-data/events.ts if this fails)', () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(EVENTS.some(e => !e.rumour && (e.endDate ?? e.eventDate) >= today)).toBe(true);
  });

  it('each event has a real date, a source and a unique id', () => {
    expect(new Set(EVENTS.map(e => e.id)).size).toBe(EVENTS.length);
    for (const e of EVENTS) {
      expect(e.eventDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (e.endDate) expect(e.endDate >= e.eventDate).toBe(true);
      expect(e.hasScheduledDate).toBe(true);
      // A link where there is one; events confirmed by hand still name their source.
      if (e.sourceUrl) expect(e.sourceUrl).toMatch(/^https:\/\//);
      else expect(e.rumour).toBeFalsy();
      expect(e.sourceName).toBeTruthy();
      // A rumour always says roughly when, and is labelled as one.
      if (e.rumour) expect([e.whenText, e.badgeLabel]).toEqual([expect.any(String), 'TBA']);
    }
  });
});

describe('selectUpcomingEvents with rumours (#352)', () => {
  it('lists dated events first, then rumours, and drops past ones', () => {
    const { selectUpcomingEvents } = require('@/utils/events');
    const base = { description: '', eventType: '', badgeLabel: '', sourceType: 'imported', hasScheduledDate: true, createdAt: '' };
    const out = selectUpcomingEvents([
      { ...base, id: 'rumour', eventDate: '2999-01-01', endDate: '2999-12-31', rumour: true, title: 'r' },
      { ...base, id: 'later', eventDate: '2999-06-01', title: 'l' },
      { ...base, id: 'past', eventDate: '2000-01-01', title: 'p' },
      { ...base, id: 'soon', eventDate: '2999-02-01', title: 's' },
    ]);
    expect(out.map((e: { id: string }) => e.id)).toEqual(['soon', 'later', 'rumour']);
  });
});

describe('selectUpcomingEvents with community posts (#697)', () => {
  const { selectUpcomingEvents } = require('@/utils/events');
  const now = Date.parse('2026-11-29T12:00:00Z');
  const base = { description: '', eventType: '', badgeLabel: '', title: 't' };
  const admin = { ...base, id: 'admin', sourceType: 'admin', hasScheduledDate: true, eventDate: '2026-12-20', createdAt: '' };
  const post = (id: string, createdAt: string) => ({
    ...base, id, sourceType: 'community', hasScheduledDate: false, eventDate: createdAt.slice(0, 10), createdAt,
  });
  const ids = (list: { id: string }[]) => list.map(e => e.id);

  it('puts a future admin event before recent community posts', () => {
    const out = selectUpcomingEvents(
      [post('p1', '2026-11-27T10:00:00Z'), post('p2', '2026-11-28T10:00:00Z'), admin], now);
    expect(ids(out)).toEqual(['admin', 'p2', 'p1']);
  });

  it('orders dated, then rumours, then community posts newest first', () => {
    const rumour = { ...admin, id: 'rumour', rumour: true };
    const out = selectUpcomingEvents(
      [post('old', '2026-11-10T00:00:00Z'), rumour, post('new', '2026-11-20T00:00:00Z'), admin], now);
    expect(ids(out)).toEqual(['admin', 'rumour', 'new', 'old']);
  });

  it('drops community posts older than 30 days', () => {
    const out = selectUpcomingEvents([post('stale', '2026-09-30T10:00:00Z'), post('fresh', '2026-11-20T10:00:00Z')], now);
    expect(ids(out)).toEqual(['fresh']);
  });
});
