import { createSupabaseUserRepository } from '@workspace/pin-repository';

// Migration 123: profile wall photos. Other collectors' walls are read
// through get_collector_wall / get_wall_photo (public, unblocked,
// unsuspended only); the owner reads and writes wall_photos directly.

type Result = { data?: unknown; error?: { code?: string; message: string } | null };
type Call = { table: string; op?: string; payload?: unknown; select?: string; filters: [string, string, unknown][] };

const MISSING = { error: { code: 'PGRST202', message: 'Could not find the function public.get_collector_wall' } };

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
        insert: (payload: unknown) => { call.op = 'insert'; call.payload = payload; return builder; },
        delete: () => { call.op = 'delete'; return builder; },
        eq: (c: string, v: unknown) => { call.filters.push(['eq', c, v]); return builder; },
        lt: (c: string, v: unknown) => { call.filters.push(['lt', c, v]); return builder; },
        order: (c: string) => { call.filters.push(['order', c, null]); return builder; },
        limit: (n: number) => { call.filters.push(['limit', '', n]); return builder; },
        single: () => Promise.resolve(result()),
        then: (resolve: (r: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return builder;
    },
  };
  return { repo: createSupabaseUserRepository(client as never), rpcCalls, fromCalls };
}

const row = { id: 'w1', image_path: 'u1/wall/1.jpg', caption: 'My lanyard', created_at: '2026-12-01T10:00:00Z' };

describe('getCollectorWall (123)', () => {
  it('reads through the function, lower-cased, with a clamped page size', async () => {
    const { repo, rpcCalls, fromCalls } = fakeClient(() => ({ data: [row, { ...row, id: 'w2', caption: null }] }));
    await expect(repo.getCollectorWall('Pat', { limit: 500 })).resolves.toEqual([
      { id: 'w1', imagePath: 'u1/wall/1.jpg', caption: 'My lanyard', createdAt: '2026-12-01T10:00:00Z' },
      { id: 'w2', imagePath: 'u1/wall/1.jpg', caption: undefined, createdAt: '2026-12-01T10:00:00Z' },
    ]);
    expect(rpcCalls).toEqual([{ name: 'get_collector_wall', args: { p_username: 'pat', p_before: null, p_limit: 60 } }]);
    expect(fromCalls).toHaveLength(0);
  });

  it('passes the paging cursor', async () => {
    const { repo, rpcCalls } = fakeClient(() => ({ data: [] }));
    await repo.getCollectorWall('pat', { before: '2026-12-01T10:00:00Z', limit: 30 });
    expect(rpcCalls[0].args).toEqual({ p_username: 'pat', p_before: '2026-12-01T10:00:00Z', p_limit: 30 });
  });

  it('shows no wall (not an error) before 123 is applied', async () => {
    const { repo } = fakeClient(() => MISSING);
    await expect(repo.getCollectorWall('pat')).resolves.toEqual([]);
  });

  it('surfaces other errors so the screen can offer a retry', async () => {
    const { repo } = fakeClient(() => ({ error: { code: '08000', message: 'offline' } }));
    await expect(repo.getCollectorWall('pat')).rejects.toThrow('offline');
  });
});

describe('getWallPhoto (123)', () => {
  it('maps the owner fields', async () => {
    const { repo } = fakeClient(() => ({
      data: [{ ...row, user_id: 'u1', owner_username: 'pat', owner_avatar_url: null }],
    }));
    await expect(repo.getWallPhoto('w1')).resolves.toEqual({
      id: 'w1', imagePath: 'u1/wall/1.jpg', caption: 'My lanyard', createdAt: '2026-12-01T10:00:00Z',
      userId: 'u1', ownerUsername: 'pat', ownerAvatarUrl: undefined,
    });
  });

  it('is null when not visible or missing', async () => {
    expect(await fakeClient(() => ({ data: [] })).repo.getWallPhoto('w1')).toBeNull();
    expect(await fakeClient(() => MISSING).repo.getWallPhoto('w1')).toBeNull();
  });
});

describe('own wall writes (123)', () => {
  it('getMyWall reads only the owner rows, newest first', async () => {
    const { repo, fromCalls } = fakeClient(() => ({}), { wall_photos: { data: [row] } });
    await expect(repo.getMyWall('u1')).resolves.toHaveLength(1);
    expect(fromCalls[0].filters).toContainEqual(['eq', 'user_id', 'u1']);
    expect(fromCalls[0].filters).toContainEqual(['order', 'created_at', null]);
  });

  it('addWallPhoto trims the caption and stores an empty one as null', async () => {
    const { repo, fromCalls } = fakeClient(() => ({}), { wall_photos: { data: row } });
    await repo.addWallPhoto('u1', { imagePath: 'u1/wall/1.jpg', caption: '   ' });
    expect(fromCalls[0].payload).toEqual({ user_id: 'u1', image_path: 'u1/wall/1.jpg', caption: null });
    await repo.addWallPhoto('u1', { imagePath: 'u1/wall/1.jpg', caption: '  Hello  ' });
    expect(fromCalls[1].payload).toEqual({ user_id: 'u1', image_path: 'u1/wall/1.jpg', caption: 'Hello' });
  });

  it('addWallPhoto surfaces the posting-limit message', async () => {
    const { repo } = fakeClient(() => ({}), {
      wall_photos: { error: { code: 'P0001', message: "You've posted a lot today. Try again tomorrow." } },
    });
    await expect(repo.addWallPhoto('u1', { imagePath: 'u1/wall/1.jpg' })).rejects.toThrow(/posted a lot today/);
  });

  it('deleteWallPhoto returns the removed file path, or null when nothing was removed', async () => {
    const one = fakeClient(() => ({}), { wall_photos: { data: [{ image_path: 'u1/wall/1.jpg' }] } });
    await expect(one.repo.deleteWallPhoto('w1')).resolves.toBe('u1/wall/1.jpg');
    expect(one.fromCalls[0]).toMatchObject({ op: 'delete', filters: [['eq', 'id', 'w1']] });
    const none = fakeClient(() => ({}), { wall_photos: { data: [] } });
    await expect(none.repo.deleteWallPhoto('w1')).resolves.toBeNull();
  });
});
