import { createSupabaseUserRepository } from '@workspace/pin-repository';

// Migration 117: other collectors' For Trade rows are read through functions
// that return public inventory fields only. Until 117 is applied the
// repository falls back to the old direct user_pins reads.

type Result = { data?: unknown; error?: { code?: string; message: string } | null };
type Call = { table: string; select?: string; filters: [string, string, unknown][] };

const MISSING = { error: { code: 'PGRST202', message: 'Could not find the function public.get_for_trade_inventory' } };

function fakeClient(rpc: (name: string, args: Record<string, unknown>) => Result, tables: Record<string, Result> = {}) {
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const fromCalls: Call[] = [];
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      const r = rpc(name, args);
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    },
    from(table: string) {
      const call: Call = { table, filters: [] };
      fromCalls.push(call);
      const result = () => {
        const r = tables[table] ?? {};
        return { data: r.data ?? null, error: r.error ?? null };
      };
      const builder: Record<string, unknown> = {
        select: (cols: string) => { call.select = cols; return builder; },
        eq: (c: string, v: unknown) => { call.filters.push(['eq', c, v]); return builder; },
        neq: (c: string, v: unknown) => { call.filters.push(['neq', c, v]); return builder; },
        in: (c: string, v: unknown) => { call.filters.push(['in', c, v]); return builder; },
        not: (c: string, _op: string, v: unknown) => { call.filters.push(['not', c, v]); return builder; },
        limit: (n: number) => { call.filters.push(['limit', '', n]); return builder; },
        maybeSingle: () => Promise.resolve(result()),
        then: (resolve: (r: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return builder;
    },
  };
  return { repo: createSupabaseUserRepository(client as never), rpcCalls, fromCalls };
}

const rpcRow = { pinhunt_id: 'PHUK-1', title: 'Figment', image_url: null, collection: 'Epcot', trader_id: 'u2', trader_username: 'pat' };

describe('getForTradeInventory (117)', () => {
  it('uses the function and never reads user_pins directly', async () => {
    const { repo, rpcCalls, fromCalls } = fakeClient(() => ({ data: [rpcRow] }));
    await expect(repo.getForTradeInventory({ viewerId: 'me', pinIds: ['PHUK-1', 'PHUK-1'] })).resolves.toEqual([
      { pinId: 'PHUK-1', title: 'Figment', imageUrl: undefined, collection: 'Epcot', traderId: 'u2', traderUsername: 'pat' },
    ]);
    expect(rpcCalls).toEqual([{ name: 'get_for_trade_inventory', args: { p_pinhunt_ids: ['PHUK-1'], p_limit: 500 } }]);
    expect(fromCalls.filter(c => c.table === 'user_pins')).toHaveLength(0);
  });

  it('sends long pin lists in batches of 500', async () => {
    const ids = Array.from({ length: 1200 }, (_, i) => `PHUK-${i}`);
    const { repo, rpcCalls } = fakeClient(() => ({ data: [] }));
    await repo.getForTradeInventory({ viewerId: 'me', pinIds: ids });
    expect(rpcCalls.map(c => (c.args.p_pinhunt_ids as string[]).length)).toEqual([500, 500, 200]);
  });

  it('without a pin list passes null and the limit', async () => {
    const { repo, rpcCalls } = fakeClient(() => ({ data: [] }));
    await repo.getForTradeInventory({ viewerId: 'me', limit: 50 });
    expect(rpcCalls[0].args).toEqual({ p_pinhunt_ids: null, p_limit: 50 });
  });

  it('an empty pin list asks nothing', async () => {
    const { repo, rpcCalls, fromCalls } = fakeClient(() => ({ data: [rpcRow] }));
    await expect(repo.getForTradeInventory({ viewerId: 'me', pinIds: [] })).resolves.toEqual([]);
    expect(rpcCalls).toHaveLength(0);
    expect(fromCalls).toHaveLength(0);
  });

  it('other errors give an empty list, not the direct read', async () => {
    const { repo, fromCalls } = fakeClient(() => ({ error: { code: '57014', message: 'timeout' } }));
    await expect(repo.getForTradeInventory({ viewerId: 'me', limit: 10 })).resolves.toEqual([]);
    expect(fromCalls).toHaveLength(0);
  });

  it('falls back to the old read when 117 is not applied', async () => {
    const { repo, fromCalls } = fakeClient(() => MISSING, {
      pins: { data: [{ id: 'uuid-1', pinhunt_id: 'PHUK-1' }] },
      user_pins: { data: [{ pin_id: 'uuid-1', user_id: 'u2', pins: { pinhunt_id: 'PHUK-1', title: 'Figment', image_url: null, collection: 'Epcot' } }] },
      profiles: { data: [{ id: 'u2', username: 'pat' }] },
    });
    await expect(repo.getForTradeInventory({ viewerId: 'me', pinIds: ['PHUK-1'] })).resolves.toEqual([
      { pinId: 'PHUK-1', title: 'Figment', imageUrl: undefined, collection: 'Epcot', traderId: 'u2', traderUsername: 'pat' },
    ]);
    const direct = fromCalls.find(c => c.table === 'user_pins')!;
    expect(direct.select).toBe('pin_id, user_id, pins(pinhunt_id, title, image_url, collection)');
    expect(direct.filters).toContainEqual(['neq', 'user_id', 'me']);
  });
});

describe('getCollectorForTradePins (117)', () => {
  it('uses the function with the lower-cased username', async () => {
    const { repo, rpcCalls, fromCalls } = fakeClient(() => ({ data: [{ pinhunt_id: 'PHUK-1', title: 'Figment', image_url: 'x.jpg', collection: null }] }));
    await expect(repo.getCollectorForTradePins('Pat')).resolves.toEqual([
      { pinId: 'PHUK-1', title: 'Figment', imageUrl: 'x.jpg', collection: undefined },
    ]);
    expect(rpcCalls).toEqual([{ name: 'get_collector_for_trade_pins', args: { p_username: 'pat' } }]);
    expect(fromCalls).toHaveLength(0);
  });

  it('falls back to the old read when 117 is not applied', async () => {
    const { repo, fromCalls } = fakeClient(() => MISSING, {
      profiles: { data: { id: 'u2' } },
      user_pins: { data: [{ pin_id: 'uuid-1', pins: { pinhunt_id: 'PHUK-1', title: 'Figment', image_url: null, collection: 'Epcot' } }] },
    });
    await expect(repo.getCollectorForTradePins('pat')).resolves.toEqual([
      { pinId: 'PHUK-1', title: 'Figment', imageUrl: undefined, collection: 'Epcot' },
    ]);
    expect(fromCalls.map(c => c.table)).toEqual(['profiles', 'user_pins']);
  });

  it('other errors give an empty list', async () => {
    const { repo, fromCalls } = fakeClient(() => ({ error: { code: '42501', message: 'permission denied' } }));
    await expect(repo.getCollectorForTradePins('pat')).resolves.toEqual([]);
    expect(fromCalls).toHaveLength(0);
  });
});

describe('getUsersWithPinForTrade (117)', () => {
  const profile = { id: 'u2', username: 'pat', display_name: 'Pat', avatar_url: null, bio: null, trading_region: null, international_trading_enabled: false, town: null, county: null, open_to_local_trades: true, open_to_postal_trades: false, happy_to_travel: false };

  it('gets collector ids from the function, then public profiles and ratings', async () => {
    const { repo, rpcCalls, fromCalls } = fakeClient(() => ({ data: [{ user_id: 'u2' }] }), {
      profiles: { data: [profile] },
      trade_ratings: { data: [{ ratee_id: 'u2', is_positive: true }] },
    });
    const traders = await repo.getUsersWithPinForTrade('PHUK-1');
    expect(rpcCalls).toEqual([{ name: 'get_pin_trader_ids', args: { p_pinhunt_id: 'PHUK-1' } }]);
    expect(fromCalls.map(c => c.table)).toEqual(['profiles', 'trade_ratings']);
    expect(traders).toHaveLength(1);
    expect(traders[0]).toMatchObject({ id: 'u2', username: 'pat', positiveRatings: 1, totalRatings: 1 });
  });

  it('no collectors means no profile read', async () => {
    const { repo, fromCalls } = fakeClient(() => ({ data: [] }));
    await expect(repo.getUsersWithPinForTrade('PHUK-1')).resolves.toEqual([]);
    expect(fromCalls).toHaveLength(0);
  });

  it('falls back to the old read when 117 is not applied', async () => {
    const { repo, fromCalls } = fakeClient(() => MISSING, {
      pins: { data: { id: 'uuid-1' } },
      user_pins: { data: [{ user_id: 'u2' }] },
      profiles: { data: [profile] },
      trade_ratings: { data: [] },
    });
    const traders = await repo.getUsersWithPinForTrade('PHUK-1');
    expect(traders.map(t => t.id)).toEqual(['u2']);
    const direct = fromCalls.find(c => c.table === 'user_pins')!;
    expect(direct.select).toBe('user_id');
    expect(direct.filters).toEqual([['eq', 'pin_id', 'uuid-1'], ['eq', 'status', 'for_trade']]);
  });

  it('other errors give an empty list', async () => {
    const { repo, fromCalls } = fakeClient(() => ({ error: { code: '57014', message: 'timeout' } }));
    await expect(repo.getUsersWithPinForTrade('PHUK-1')).resolves.toEqual([]);
    expect(fromCalls).toHaveLength(0);
  });
});
