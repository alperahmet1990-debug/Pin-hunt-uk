import { createSupabaseUserRepository } from '@workspace/pin-repository';

// Migration 128 (#1158, #1160): a deleted collector's id on a kept trade or
// report is null. The repository maps it to '' and never looks it up.

type Rows = Record<string, unknown[]>;

function fakeClient(rows: Rows) {
  const calls: { table: string; inIds?: unknown[] }[] = [];
  const client = {
    from(table: string) {
      const call: { table: string; inIds?: unknown[] } = { table };
      calls.push(call);
      const builder: Record<string, unknown> = {
        select: () => builder,
        or: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        in: (col: string, v: unknown[]) => { if (col === 'id') call.inIds = v; return builder; },
        then: (resolve: (r: { data: unknown; error: null }) => unknown) =>
          Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve),
      };
      return builder;
    },
  };
  return { repo: createSupabaseUserRepository(client as never), calls };
}

const trade = (over: Record<string, unknown>) => ({
  id: 't1', initiator_id: 'me', recipient_id: 'ben', status: 'completed',
  created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ...over,
});

describe('deleted accounts in the repository (128)', () => {
  it('a kept trade: the deleted side is "" and marked, and no profile lookup is made for it', async () => {
    const { repo, calls } = fakeClient({
      trades: [trade({ id: 't1', recipient_id: null, counterparty_deleted_at: '2026-12-10T10:00:00Z' }), trade({ id: 't2' })],
      profiles: [{ id: 'ben', username: 'ben' }],
    });
    const trades = await repo.getUserTrades('me');
    const t1 = trades.find(t => t.id === 't1')!;
    expect(t1).toMatchObject({ initiatorId: 'me', recipientId: '', counterpartyDeleted: true });
    expect(t1.otherUsername).toBeUndefined();
    expect(trades.find(t => t.id === 't2')).toMatchObject({ recipientId: 'ben', otherUsername: 'ben' });
    expect(trades.find(t => t.id === 't2')!.counterpartyDeleted).toBeUndefined();
    const lookups = calls.filter(c => c.table === 'profiles').flatMap(c => c.inIds ?? []);
    expect(lookups).toEqual(['ben']);
  });

  it('only deleted counterparties: no profile lookup at all', async () => {
    const { repo, calls } = fakeClient({
      trades: [trade({ initiator_id: null, recipient_id: 'me', counterparty_deleted_at: '2026-12-10T10:00:00Z' })],
    });
    const [t] = await repo.getUserTrades('me');
    expect(t).toMatchObject({ initiatorId: '', recipientId: 'me', counterpartyDeleted: true });
    expect(calls.some(c => c.table === 'profiles')).toBe(false);
  });

  it('a kept report: a deleted reporter or reported collector is ""', async () => {
    const { repo } = fakeClient({
      user_reports: [
        { id: 'r1', reporter_id: null, reported_user_id: 'ana', reason: 'rude', created_at: '2026-12-01T10:00:00Z' },
        { id: 'r2', reporter_id: 'ben', reported_user_id: null, reason: 'spam', created_at: '2026-12-02T10:00:00Z' },
      ],
    });
    const reports = await repo.getUserReports();
    expect(reports.find(r => r.id === 'r1')).toMatchObject({ reporterId: '', reportedUserId: 'ana' });
    expect(reports.find(r => r.id === 'r2')).toMatchObject({ reporterId: 'ben', reportedUserId: '' });
  });
});
