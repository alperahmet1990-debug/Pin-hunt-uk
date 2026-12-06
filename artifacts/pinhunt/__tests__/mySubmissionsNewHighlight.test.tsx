import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import MySubmissionsScreen from '../app/my-submissions';

const baseSub = {
  brand: 'Disney',
  frontImagePath: 'a/front.jpg',
  createdAt: '2026-11-01T00:00:00Z',
  name: '',
};
const mockSubs = [
  { ...baseSub, id: 's1', status: 'approved', name: 'Approved Pin' },
  { ...baseSub, id: 's2', status: 'needs_changes', name: 'Changes Pin' },
];

// Mimics the real context: markAllSeen() empties unseenIds.
let mockUnseen = new Set(['s1', 's2']);
const mockMarkAllSeen = jest.fn(() => { mockUnseen = new Set(); });

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  Stack: { Screen: () => null },
}));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: { storage: { from: () => ({ createSignedUrl: async () => ({ data: null }) }) } },
}));
// Stable identity: the screen's load() depends on `repo`.
const mockMarketplace = { userId: 'u1', repo: { getMyPinSubmissions: async () => mockSubs, getMyContributedImages: async () => [] } };
jest.mock('@/hooks/useMarketplace', () => ({
  useMarketplace: () => mockMarketplace,
}));
jest.mock('@/context/SubmissionNotificationsContext', () => ({
  useSubmissionNotifications: () => ({ unseenIds: mockUnseen, markAllSeen: mockMarkAllSeen }),
}));
jest.mock('@/utils/suggestPin', () => ({
  submissionDisplayName: (s: { name: string }) => s.name,
}));

afterEach(() => { jest.clearAllMocks(); });

describe('My Submissions NEW highlight (#699)', () => {
  it('keeps NEW on unseen cards after markAllSeen clears the context', async () => {
    const view = await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('Approved Pin')).toBeTruthy());
    expect(mockMarkAllSeen).toHaveBeenCalled();
    expect(screen.getAllByText('NEW')).toHaveLength(2);

    // Re-render with the context already cleared: still NEW (snapshot).
    await view.rerender(<MySubmissionsScreen />);
    expect(screen.getAllByText('NEW')).toHaveLength(2);
  });

  it('shows no NEW on the next visit', async () => {
    mockUnseen = new Set();
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('Approved Pin')).toBeTruthy());
    expect(screen.queryByText('NEW')).toBeNull();
  });
});
