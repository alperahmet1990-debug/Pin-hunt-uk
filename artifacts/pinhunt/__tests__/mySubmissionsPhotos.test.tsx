import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import MySubmissionsScreen from '../app/my-submissions';

const base = { uploadedBy: 'u1', storagePath: 'u1/p/1.jpg', contributorConsentAt: '2026-12-01T00:00:00Z', pinId: 'x' };
let mockPhotos: unknown[] = [];
let mockPhotosFail = false;
const mockPush = jest.fn();

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  Stack: { Screen: () => null },
}));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: { storage: { from: () => ({ createSignedUrl: async () => ({ data: null }) }) } },
}));
const mockMarketplace = {
  userId: 'u1',
  repo: {
    getMyPinSubmissions: async () => [],
    getMyContributedImages: async () => {
      if (mockPhotosFail) throw new Error('boom');
      return mockPhotos;
    },
  },
};
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => mockMarketplace }));
jest.mock('@/context/SubmissionNotificationsContext', () => ({
  useSubmissionNotifications: () => ({ unseenIds: new Set(), markAllSeen: jest.fn() }),
}));

afterEach(() => { jest.clearAllMocks(); mockPhotosFail = false; });

describe('My Submissions photo contributions (#920)', () => {
  it('shows pending, approved and not-used photos with the admin reason', async () => {
    mockPhotos = [
      { ...base, id: 'i1', status: 'pending', pinTitle: 'Mickey Pin', createdAt: '2026-12-03T00:00:00Z' },
      { ...base, id: 'i2', status: 'approved', pinTitle: 'Stitch Pin', pinhuntId: 'PHUK-00000002', createdAt: '2026-12-02T00:00:00Z' },
      { ...base, id: 'i3', status: 'rejected', pinTitle: 'Elsa Pin', reviewerNotes: 'Photo is blurry', createdAt: '2026-12-01T00:00:00Z' },
    ];
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('Photos you sent')).toBeTruthy());
    expect(screen.getByText('Pending review')).toBeTruthy();
    expect(screen.getByText('Approved')).toBeTruthy();
    expect(screen.getByText('Now the photo for Stitch Pin.')).toBeTruthy();
    expect(screen.getByText('Not used')).toBeTruthy();
    expect(screen.getByText('Photo is blurry')).toBeTruthy();
    expect(screen.queryByText('No submissions yet')).toBeNull();
  });

  it('says when no reason was given for an unused photo', async () => {
    mockPhotos = [{ ...base, id: 'i4', status: 'rejected', pinTitle: 'Elsa Pin', createdAt: '2026-12-01T00:00:00Z' }];
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('No reason was given.')).toBeTruthy());
  });

  it('keeps the empty state when there are no photos and no pins', async () => {
    mockPhotos = [];
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('No submissions yet')).toBeTruthy());
    expect(screen.queryByText('Photos you sent')).toBeNull();
  });

  it('still loads when photos fail to load', async () => {
    mockPhotosFail = true;
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('No submissions yet')).toBeTruthy());
  });
});
