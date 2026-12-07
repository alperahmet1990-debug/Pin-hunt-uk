import { computeCatalogueBrowseFacets, createSupabasePinRepository, parseCatalogueBrowseFacets } from '@workspace/pin-repository';

// getCatalogueBrowseFacets (#976): catalogue_browse_facets (migration 109),
// or null while the function is missing so the app keeps its fixed lists.

function fakeClient(result: { data?: unknown; error?: { code?: string; message: string } | null; status?: number }) {
  const calls: Array<[string, unknown]> = [];
  const client = {
    rpc: (fn: string, args: unknown) => { calls.push([fn, args]); return Promise.resolve({ data: null, error: null, status: 200, ...result }); },
  };
  return { client: client as any, calls };
}

const RAW = {
  sets: [['Festive 2025', 3], ['Hidden Disney 2026', 24]],
  sets_truncated: false,
  years: [[2026, 24], [2025, 3]],
  editions: [['Limited Edition', 20], ['limited_edition', 7]],
};

describe('getCatalogueBrowseFacets', () => {
  it('calls the function with search words and filters, and reads its counts', async () => {
    const { client, calls } = fakeClient({ data: RAW });
    const repo = createSupabasePinRepository(client);
    const f = await repo.getCatalogueBrowseFacets({ query: 'stitch, ears', year: 2026, editions: ['Limited Edition', 'limited_edition'] });
    expect(calls).toEqual([['catalogue_browse_facets', {
      p_tokens: ['stitch', 'ears'], p_set: null, p_year: 2026, p_editions: ['Limited Edition', 'limited_edition'],
    }]]);
    expect(f).toEqual({
      sets: [{ value: 'Festive 2025', count: 3 }, { value: 'Hidden Disney 2026', count: 24 }],
      setsTruncated: false,
      years: [{ value: 2026, count: 24 }, { value: 2025, count: 3 }],
      editions: [{ value: 'Limited Edition', count: 20 }, { value: 'limited_edition', count: 7 }],
    });
  });

  it('sends no editions as null', async () => {
    const { client, calls } = fakeClient({ data: RAW });
    await createSupabasePinRepository(client).getCatalogueBrowseFacets({ setName: 'Festive 2025', editions: [] });
    expect(calls[0][1]).toEqual({ p_tokens: [], p_set: 'Festive 2025', p_year: null, p_editions: null });
  });

  it.each([
    ['PGRST202', { error: { code: 'PGRST202', message: 'Could not find the function' }, status: 404 }],
    ['42883', { error: { code: '42883', message: 'function does not exist' }, status: 404 }],
    ['a bare 404', { error: { message: 'Not Found' }, status: 404 }],
  ])('resolves null when the function is missing (%s), and stops asking', async (_name, result) => {
    const { client, calls } = fakeClient(result);
    const repo = createSupabasePinRepository(client);
    await expect(repo.getCatalogueBrowseFacets({})).resolves.toBeNull();
    await expect(repo.getCatalogueBrowseFacets({ year: 2026 })).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('throws other errors (the screen then keeps its fixed lists)', async () => {
    const { client } = fakeClient({ error: { code: '57014', message: 'canceling statement due to statement timeout' }, status: 500 });
    await expect(createSupabasePinRepository(client).getCatalogueBrowseFacets({})).rejects.toThrow('statement timeout');
  });
});

describe('parseCatalogueBrowseFacets', () => {
  it('skips malformed and empty entries', () => {
    expect(parseCatalogueBrowseFacets({ sets: [['A', 2], ['', 1], ['B', 0], 'x', [3, 1]], years: [['2026', 1], [2025, 2]], editions: null }))
      .toEqual({ sets: [{ value: 'A', count: 2 }], setsTruncated: false, years: [{ value: 2025, count: 2 }], editions: [] });
    expect(parseCatalogueBrowseFacets(null)).toEqual({ sets: [], setsTruncated: false, years: [], editions: [] });
  });
});

describe('computeCatalogueBrowseFacets (mock mode)', () => {
  const rows = [
    { id: '1', title: 'a', setName: 'Hidden Disney 2026', releaseYear: 2026, edition: 'Limited Edition' },
    { id: '2', title: 'b', setName: 'Hidden Disney 2026', releaseYear: 2026, edition: 'Open Edition' },
    { id: '3', title: 'c', setName: 'Festive 2025', releaseYear: 2025, edition: 'Open Edition' },
    { id: '4', title: 'd', setName: 'Uncategorised', releaseYear: 2025, edition: 'Limited Edition' },
  ];
  it('each list applies the other filters but not its own', () => {
    const f = computeCatalogueBrowseFacets(rows, { editions: ['Limited Edition', 'limited_edition'], year: 2026 });
    expect(f.sets).toEqual([{ value: 'Hidden Disney 2026', count: 1 }]);
    expect(f.years).toEqual([{ value: 2026, count: 1 }, { value: 2025, count: 1 }]);
    expect(f.editions).toEqual([{ value: 'Limited Edition', count: 1 }, { value: 'Open Edition', count: 1 }]);
  });
  it('counts uncategorised pins without listing them as a set', () => {
    const f = computeCatalogueBrowseFacets(rows, {});
    expect(f.sets.map(s => s.value)).toEqual(['Festive 2025', 'Hidden Disney 2026']);
    expect(f.years).toEqual([{ value: 2026, count: 2 }, { value: 2025, count: 2 }]);
  });
});
