/**
 * #1099: every Supabase request carries the client API level, which the
 * minimum-version check and future legacy RPC guards read.
 */
const mockCreateClient = jest.fn((..._args: unknown[]) => ({}));
jest.mock('@supabase/supabase-js', () => ({ createClient: (...a: unknown[]) => mockCreateClient(...a) }));

describe('supabase client', () => {
  it('sends x-pinhunt-api-level on every request', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('../lib/supabase');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { CLIENT_API_LEVEL, CLIENT_API_LEVEL_HEADER } = require('../constants/clientApi');
    expect(CLIENT_API_LEVEL_HEADER).toBe('x-pinhunt-api-level');
    const options = mockCreateClient.mock.calls[0][2] as { global?: { headers?: Record<string, string> } };
    expect(options.global?.headers?.[CLIENT_API_LEVEL_HEADER]).toBe(String(CLIENT_API_LEVEL));
  });
});
