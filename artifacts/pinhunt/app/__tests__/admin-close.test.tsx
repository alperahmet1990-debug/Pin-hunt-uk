/**
 * #994: the Admin home (first screen of the nested admin stack) shows a
 * "Close Admin" chevron at the top left. It goes back when the root stack has
 * history, otherwise it opens the Profile tab.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import AdminLayout from '../admin/_layout';

const mockRouter = { back: jest.fn(), replace: jest.fn(), push: jest.fn() };
const mockNavigation = { canGoBack: jest.fn(() => true) };
const mockScreens: Record<string, any> = {};

jest.mock('expo-router', () => {
  const Stack = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  Stack.Screen = ({ name, options }: { name: string; options: unknown }) => {
    mockScreens[name] = options;
    return null;
  };
  return {
    Stack,
    useRouter: () => mockRouter,
    useNavigation: () => mockNavigation,
    useSegments: () => ['admin'],
  };
});
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: { isAdmin: true }, loading: false }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { user: { id: 'u' } } }) }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAppCreator: false, loading: false }) }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => new Proxy({}, { get: () => '#000000' }) }));

async function renderCloseButton() {
  await render(<AdminLayout />);
  const index = mockScreens.index;
  expect(index.title).toBe('Admin');
  expect(typeof index.headerLeft).toBe('function');
  return render(<>{index.headerLeft({ tintColor: '#123456', canGoBack: false })}</>);
}

describe('Admin home close button (#994)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const k of Object.keys(mockScreens)) delete mockScreens[k];
  });

  it('shows a top-left "Close Admin" button that goes back', async () => {
    const { getByLabelText } = await renderCloseButton();
    const button = getByLabelText('Close Admin');
    expect(button).toBeTruthy();
    await fireEvent.press(button);
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('opens the Profile tab when there is no history', async () => {
    mockNavigation.canGoBack.mockReturnValue(false);
    const { getByLabelText } = await renderCloseButton();
    await fireEvent.press(getByLabelText('Close Admin'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/(tabs)/profile');
    expect(mockRouter.back).not.toHaveBeenCalled();
    mockNavigation.canGoBack.mockReturnValue(true);
  });

  it('only adds the button to the Admin home, so other admin screens keep the native Back', async () => {
    await render(<AdminLayout />);
    expect(mockScreens.submissions?.headerLeft).toBeUndefined();
    expect(mockScreens.catalogue?.headerLeft).toBeUndefined();
  });
});
