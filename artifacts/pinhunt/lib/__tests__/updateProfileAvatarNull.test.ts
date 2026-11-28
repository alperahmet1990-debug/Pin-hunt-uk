import { createSupabaseUserRepository } from '@workspace/pin-repository';

// Remove Photo (UXR-18): `avatarUrl: null` must reach the upsert as avatar_url: null,
// while `undefined` leaves the stored value alone.
function fakeClient() {
  const upserts: Array<Record<string, unknown>> = [];
  const builder: any = {
    upsert: (row: Record<string, unknown>) => { upserts.push(row); return builder; },
    select: () => builder,
    single: () => Promise.resolve({ data: { id: 'u1', username: 'alper1990', avatar_url: null }, error: null }),
  };
  return { client: { from: () => builder, rpc: () => Promise.resolve({ data: null, error: null }) } as any, upserts };
}

describe('updateMyProfile avatarUrl', () => {
  it('writes avatar_url: null when avatarUrl is null', async () => {
    const { client, upserts } = fakeClient();
    await createSupabaseUserRepository(client).updateMyProfile('u1', { avatarUrl: null });
    expect(upserts[0]).toHaveProperty('avatar_url', null);
  });

  it('leaves avatar_url out when avatarUrl is undefined', async () => {
    const { client, upserts } = fakeClient();
    await createSupabaseUserRepository(client).updateMyProfile('u1', { avatarUrl: undefined });
    expect(upserts[0]).not.toHaveProperty('avatar_url');
  });
});
