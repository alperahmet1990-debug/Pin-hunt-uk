import { createSupabasePinRepository } from '@workspace/pin-repository';

// getCatalogueBrowsePage with a typed search (#982): catalogue_browse_search
// (migration 110, forgiving matching) ordered best match first with sets kept
// whole; search_catalogue_pins (076) with the set order while 110 is missing;
// the table query while both are missing.

type Missing = 'catalogue_browse_search' | 'search_catalogue_pins';

function fakeClient(missing: Missing[] = []) {
  // Only queries that were run (awaited) are logged: the repository builds
  // the table query up front, as a type anchor, without running it.
  const log: { source: string; args?: unknown; orders: Array<[string, unknown]>; ors: string[] }[] = [];
  const builder = (source: string, args?: unknown) => {
    const entry = { source, args, orders: [] as Array<[string, unknown]>, ors: [] as string[] };
    const b: any = {
      select: () => b,
      is: () => b,
      in: () => b,
      neq: () => b,
      eq: () => b,
      or: (f: string) => { entry.ors.push(f); return b; },
      order: (col: string, opts?: unknown) => { entry.orders.push([col, opts]); return b; },
      range: () => b,
      then: (resolve: (v: unknown) => void) => (log.push(entry), resolve(
        missing.includes(source as Missing)
          ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' }, count: null }
          : { data: [{ pinhunt_id: 'PHUK-00000007', title: 'Hidden Mickey Completer', collection: 'Hidden Mickey 2023' }], error: null, count: 1 },
      )),
    };
    return b;
  };
  const client = { from: () => builder('table'), rpc: (fn: string, args: unknown) => builder(fn, args) };
  return { client: client as any, log };
}

const BEST_MATCH = [
  ['set_rank', { ascending: false }],
  ['collection', undefined],
  ['match_rank', { ascending: false }],
  ['title', undefined],
  ['pinhunt_id', undefined],
];
const SET_ORDER = ['collection', 'title', 'pinhunt_id'];

describe('Browse page, typed search', () => {
  it('uses the forgiving search and orders best match first, sets kept whole', async () => {
    const { client, log } = fakeClient();
    const page = await createSupabasePinRepository(client).getCatalogueBrowsePage({ query: 'hiden mickey', offset: 0, limit: 240 });
    expect(log).toHaveLength(1);
    expect(log[0].source).toBe('catalogue_browse_search');
    expect(log[0].args).toEqual({ p_tokens: ['hiden', 'mickey'] });
    expect(log[0].orders).toEqual(BEST_MATCH);
    expect(page.rows[0]).toMatchObject({ id: 'PHUK-00000007', setName: 'Hidden Mickey 2023' });
  });

  it('orders the rest of one set the same way (the pager fetches a set tail by name)', async () => {
    const { client, log } = fakeClient();
    await createSupabasePinRepository(client).getCatalogueBrowsePage({ query: 'wdw wave-a', setName: 'Wave A', offset: 3, limit: 1000 });
    expect(log[0].orders).toEqual(BEST_MATCH);
  });

  it('keeps the set order when nothing is typed, and newest first when asked', async () => {
    const { client, log } = fakeClient();
    const repo = createSupabasePinRepository(client);
    await repo.getCatalogueBrowsePage({ offset: 0, limit: 240 });
    await repo.getCatalogueBrowsePage({ query: 'stitch', sort: 'newest', offset: 0, limit: 13 });
    expect(log.map(l => l.source)).toEqual(['table', 'catalogue_browse_search']);
    expect(log[0].orders.map(o => o[0])).toEqual(SET_ORDER);
    expect(log[1].orders).toEqual([['pinhunt_id', { ascending: false }]]);
  });

  it('falls back to 076 with the set order while 110 is missing, and stops asking for 110', async () => {
    const { client, log } = fakeClient(['catalogue_browse_search']);
    const repo = createSupabasePinRepository(client);
    const page = await repo.getCatalogueBrowsePage({ query: 'stitch', offset: 0, limit: 240 });
    await repo.getCatalogueBrowsePage({ query: 'stitch', offset: 240, limit: 240 });
    expect(page.rows).toHaveLength(1);
    expect(log.map(l => l.source)).toEqual(['catalogue_browse_search', 'search_catalogue_pins', 'search_catalogue_pins']);
    expect(log[1].args).toEqual({ p_tokens: ['stitch'], p_character: null });
    expect(log[1].orders.map(o => o[0])).toEqual(SET_ORDER);
  });

  it('falls back to the table query while 110 and 076 are missing', async () => {
    const { client, log } = fakeClient(['catalogue_browse_search', 'search_catalogue_pins']);
    const page = await createSupabasePinRepository(client).getCatalogueBrowsePage({ query: 'stitch', offset: 0, limit: 240 });
    expect(page.rows).toHaveLength(1);
    expect(log.map(l => l.source)).toEqual(['catalogue_browse_search', 'search_catalogue_pins', 'table']);
    expect(log[2].ors.some(f => f.startsWith('title.ilike.%stitch%'))).toBe(true);
    expect(log[2].orders.map(o => o[0])).toEqual(SET_ORDER);
  });

  it('sends the filter counts the same words as the page', async () => {
    const query = 'wdw hidden disney wave a cupcakes chip figment dale pluto';
    const { client, log } = fakeClient();
    const facetCalls: unknown[] = [];
    const repo = createSupabasePinRepository({
      ...client,
      rpc: (fn: string, args: unknown) => {
        if (fn === 'catalogue_browse_facets') { facetCalls.push(args); return Promise.resolve({ data: {}, error: null, status: 200 }); }
        return client.rpc(fn, args);
      },
    } as any);
    await repo.getCatalogueBrowsePage({ query, offset: 0, limit: 240 });
    await repo.getCatalogueBrowseFacets({ query });
    expect((facetCalls[0] as { p_tokens: string[] }).p_tokens).toEqual((log[0].args as { p_tokens: string[] }).p_tokens);
    expect((facetCalls[0] as { p_tokens: string[] }).p_tokens).toHaveLength(10); // more than 109's 8: not cut short in the app
  });

  it('caps the words sent at 50, the same for the page and the filter counts', async () => {
    const query = Array.from({ length: 70 }, (_, i) => `w${i}`).join(' ');
    const { client, log } = fakeClient();
    const facetCalls: unknown[] = [];
    const repo = createSupabasePinRepository({
      ...client,
      rpc: (fn: string, args: unknown) => {
        if (fn === 'catalogue_browse_facets') { facetCalls.push(args); return Promise.resolve({ data: {}, error: null, status: 200 }); }
        return client.rpc(fn, args);
      },
    } as any);
    await repo.getCatalogueBrowsePage({ query, offset: 0, limit: 240 });
    await repo.getCatalogueBrowseFacets({ query });
    const page = (log[0].args as { p_tokens: string[] }).p_tokens;
    expect(page).toHaveLength(50);
    expect((facetCalls[0] as { p_tokens: string[] }).p_tokens).toEqual(page);
  });
});
