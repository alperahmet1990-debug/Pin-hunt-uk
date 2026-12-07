import { createSupabasePinRepository } from '@workspace/pin-repository';

// getCatalogueBrowsePage({ sort: 'newest' }) for Home "New in the catalogue" (#917):
// newest pinhunt_id first, on the same public filters as Browse Catalogue.

function fakeClient() {
  const orders: Array<[string, unknown]> = [];
  const eqs: Array<[string, unknown]> = [];
  const builder: any = {
    select: () => builder,
    is: () => builder,
    in: () => builder,
    or: () => builder,
    neq: () => builder,
    eq: (col: string, v: unknown) => { eqs.push([col, v]); return builder; },
    order: (col: string, opts?: unknown) => { orders.push([col, opts]); return builder; },
    range: () => builder,
    then: (resolve: (v: unknown) => void) => resolve({
      data: [{ pinhunt_id: 'PHUK-10000009', title: 'Stitch Snowman', collection: 'Festive 2026', image_url: null }],
      error: null, count: null,
    }),
  };
  return { client: { from: () => builder, rpc: () => builder } as any, orders, eqs };
}

describe('Browse page, newest first', () => {
  it('orders by pinhunt_id, newest first, only public verified pins', async () => {
    const { client, orders, eqs } = fakeClient();
    const page = await createSupabasePinRepository(client).getCatalogueBrowsePage({ sort: 'newest', offset: 0, limit: 13 });
    expect(orders).toEqual([['pinhunt_id', { ascending: false }]]);
    expect(eqs).toContainEqual(['verification_status', 'verified']);
    expect(page.rows[0]).toMatchObject({ id: 'PHUK-10000009', setName: 'Festive 2026', imageUrl: undefined });
  });

  it('keeps the set order by default', async () => {
    const { client, orders } = fakeClient();
    await createSupabasePinRepository(client).getCatalogueBrowsePage({ offset: 0, limit: 10 });
    expect(orders.map(o => o[0])).toEqual(['collection', 'title', 'pinhunt_id']);
  });
});
