import React from 'react';
import { Share } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import EditProfileScreen from '../app/edit-profile';

// #147: opt-in public pages for the ISO and For Trade lists, off by default.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { user: { id: 'u1' }, access_token: 't' } }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }), useLocalSearchParams: () => ({}) }));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('@/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: false }));
jest.mock('@/lib/apiBase', () => ({ API_BASE: 'https://api.example.com/api' }));

const mockUpdate = jest.fn();
const mockSetSharing = jest.fn();
let mockGetSharing: jest.Mock | undefined;
jest.mock('@/context/ProfileContext', () => ({
  useProfile: () => ({
    profile: { username: 'pinfan', profileVisibility: 'public' },
    updateMyProfile: mockUpdate,
    checkUsernameAvailable: jest.fn(() => Promise.resolve(true)),
    refreshProfile: jest.fn(() => Promise.resolve()),
    getListSharing: mockGetSharing,
    setListSharing: mockSetSharing,
  }),
}));

beforeEach(() => {
  mockUpdate.mockReset().mockResolvedValue({});
  mockSetSharing.mockReset().mockResolvedValue(undefined);
});

describe('Edit Profile: shared lists (#147)', () => {
  it('is hidden when the setting is not available yet (migration not applied)', async () => {
    mockGetSharing = jest.fn().mockResolvedValue(null);
    await render(<EditProfileScreen />);
    await waitFor(() => expect(mockGetSharing).toHaveBeenCalled());
    expect(screen.queryByText('Share my ISO list')).toBeNull();
  });

  it('shows both lists off by default and saves only what changed', async () => {
    mockGetSharing = jest.fn().mockResolvedValue({ iso: false, trade: false });
    await render(<EditProfileScreen />);
    expect(await screen.findByText('Share my ISO list')).toBeTruthy();
    expect(screen.getByText('Share my For Trade list')).toBeTruthy();
    const isoSwitch = screen.getByLabelText('Share my ISO list');
    const tradeSwitch = screen.getByLabelText('Share my For Trade list');
    expect(isoSwitch.props.value).toBe(false);
    expect(tradeSwitch.props.value).toBe(false);

    await fireEvent(tradeSwitch, 'valueChange', true);
    // The link shows at once, with a reminder that it starts working on save.
    expect(screen.getByText('https://api.example.com/u/pinfan/trade')).toBeTruthy();
    expect(screen.getByText('Save changes to turn this page on.')).toBeTruthy();

    await fireEvent.press(screen.getByText('Save Changes'));
    await waitFor(() => expect(mockSetSharing).toHaveBeenCalledWith({ trade: true }));
  });

  it('does not touch the setting when nothing changed', async () => {
    mockGetSharing = jest.fn().mockResolvedValue({ iso: true, trade: false });
    await render(<EditProfileScreen />);
    await screen.findByText('Share my ISO list');
    await fireEvent.press(screen.getByText('Save Changes'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockSetSharing).not.toHaveBeenCalled();
  });

  it('offers the link of a saved, shared list through the share sheet', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    mockGetSharing = jest.fn().mockResolvedValue({ iso: true, trade: false });
    await render(<EditProfileScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Share link' }));
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ message: 'https://api.example.com/u/pinfan/iso' }));
    share.mockRestore();
  });

  it('turning a list off is saved too', async () => {
    mockGetSharing = jest.fn().mockResolvedValue({ iso: true, trade: true });
    await render(<EditProfileScreen />);
    await screen.findByText('Share my ISO list');
    await fireEvent(screen.getByLabelText('Share my ISO list'), 'valueChange', false);
    expect(screen.queryByText('https://api.example.com/u/pinfan/iso')).toBeNull();
    await fireEvent.press(screen.getByText('Save Changes'));
    await waitFor(() => expect(mockSetSharing).toHaveBeenCalledWith({ iso: false }));
  });

  it('says the pages stay hidden while the profile is private', async () => {
    mockGetSharing = jest.fn().mockResolvedValue({ iso: true, trade: false });
    await render(<EditProfileScreen />);
    await screen.findByText('Share my ISO list');
    expect(screen.queryByText(/stay hidden until you make it public/)).toBeNull();
    await fireEvent.press(screen.getByText('Private'));
    expect(screen.getByText(/stay hidden until you make it public/)).toBeTruthy();
  });
});
