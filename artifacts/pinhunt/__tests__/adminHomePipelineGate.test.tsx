import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import AdminIndexScreen from '../app/admin/index';

// #931: only the App Creator sees the image pipeline card on Admin home.

let mockIsAppCreator = false;
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => void) => { const React = require('react'); React.useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: null }) }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAdmin: true, isAppCreator: mockIsAppCreator }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok' } }) }));
jest.mock('@/components/admin/PictureIndexRow', () => ({ PictureIndexRow: () => null }));
jest.mock('@/components/admin/PipelineCard', () => {
  const { Text } = require('react-native');
  return { PipelineCard: () => <Text>pipeline card</Text> };
});

beforeEach(() => {
  globalThis.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })) as unknown as typeof fetch;
});

it('a plain admin does not see the pipeline card', async () => {
  mockIsAppCreator = false;
  await render(<AdminIndexScreen />);
  await waitFor(() => expect(screen.getByText('Admin')).toBeTruthy());
  expect(screen.queryByText('pipeline card')).toBeNull();
});

it('the App Creator does', async () => {
  mockIsAppCreator = true;
  await render(<AdminIndexScreen />);
  expect(await screen.findByText('pipeline card')).toBeTruthy();
});
