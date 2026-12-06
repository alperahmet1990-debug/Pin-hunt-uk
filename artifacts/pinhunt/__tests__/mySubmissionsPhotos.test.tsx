import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import MySubmissionsScreen from '../app/my-submissions';

// #920: photo contributions in My Submissions, with what happened to each.

const mockPush = jest.fn();
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  Stack: { Screen: () => null },
}));
const mockSigned = jest.fn(async (paths: string[]) => ({ data: paths.map(p => ({ path: p, signedUrl: `https://signed/${p}` })) }));
const mockBucket = jest.fn();
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: {
    storage: {
      from: (bucket: string) => {
        mockBucket(bucket);
        return { createSignedUrl: async () => ({ data: null }), createSignedUrls: mockSigned };
      },
    },
  },
}));

const img = (over: Record<string, unknown>) => ({
  pinId: 'uuid', uploadedBy: 'u1', contributorConsentAt: '2026-12-01T00:00:00Z', createdAt: '2026-12-05T10:00:00Z', ...over,
});
let mockSubs: unknown[] = [];
let mockImages: unknown[] = [];
let mockFail = false;
const mockMarketplace = {
  userId: 'u1',
  repo: {
    getMyPinSubmissions: async () => mockSubs,
    getMyContributedImages: jest.fn(async () => { if (mockFail) throw new Error('boom'); return mockImages; }),
  },
};
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => mockMarketplace }));
jest.mock('@/context/SubmissionNotificationsContext', () => ({
  useSubmissionNotifications: () => ({ unseenIds: new Set(), markAllSeen: jest.fn() }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSubs = [];
  mockFail = false;
  mockImages = [
    img({ id: 'i1', status: 'pending', pinhuntId: 'PHUK-1', pinTitle: 'Dumbo Flight', storagePath: 'u1/p1/1.jpg' }),
    img({ id: 'i2', status: 'approved', pinhuntId: 'PHUK-2', pinTitle: 'Stitch Aloha', storagePath: 'u1/p2/2.jpg', reviewerNotes: 'Lovely' }),
    img({ id: 'i3', status: 'rejected', pinhuntId: 'PHUK-3', pinTitle: 'Castle Night', storagePath: 'u1/p3/3.jpg', reviewerNotes: 'Too blurry to read the backstamp.' }),
    img({ id: 'i4', status: 'rejected', pinhuntId: 'PHUK-4', pinTitle: 'Tink', storagePath: 'u1/p4/4.jpg' }),
    img({ id: 'i5', status: 'pending', pinhuntId: 'PHUK-5', pinTitle: 'Admin crop', storagePath: 'x/5.jpg', source: 'pinhunt_board_scan' }),
  ];
});

describe('My Submissions: photos you sent (#920)', () => {
  it('shows waiting, approved and not used, with the reason, and no empty state', async () => {
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByTestId('photo-contributions')).toBeTruthy());
    expect(screen.getByText('PHOTOS YOU SENT · 4')).toBeTruthy();
    expect(within(screen.getByTestId('photo-contribution-i1')).getByText('Waiting for review')).toBeTruthy();
    expect(within(screen.getByTestId('photo-contribution-i2')).getByText('Approved')).toBeTruthy();
    const notUsed = screen.getByTestId('photo-contribution-i3');
    expect(within(notUsed).getByText('Not used')).toBeTruthy();
    expect(within(notUsed).getByText('Too blurry to read the backstamp.')).toBeTruthy();
    expect(within(screen.getByTestId('photo-contribution-i4')).getByText('No reason was given.')).toBeTruthy();
    // Approval notes aren't a reason and aren't shown.
    expect(screen.queryByText('Lovely')).toBeNull();
    expect(screen.queryByText('No submissions yet')).toBeNull();
  });

  it('leaves out an admin\'s board-scan crops', async () => {
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByTestId('photo-contributions')).toBeTruthy());
    expect(screen.queryByText('Admin crop')).toBeNull();
  });

  it('signs thumbnails from the contributor\'s private bucket in one call', async () => {
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(mockSigned).toHaveBeenCalledTimes(1));
    expect(mockBucket).toHaveBeenCalledWith('pin-contributed-images');
    expect(mockSigned.mock.calls[0][0]).toEqual(['u1/p1/1.jpg', 'u1/p2/2.jpg', 'u1/p3/3.jpg', 'u1/p4/4.jpg']);
  });

  it('an approved photo links to its pin', async () => {
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByTestId('photo-contribution-i2')).toBeTruthy());
    await fireEvent.press(within(screen.getByTestId('photo-contribution-i2')).getByText('Now this pin’s photo. Thanks!'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-2' } });
  });

  it('no photos and no pins: the usual empty state', async () => {
    mockImages = [];
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText('No submissions yet')).toBeTruthy());
    expect(screen.queryByTestId('photo-contributions')).toBeNull();
  });

  it('says so when the photos can\'t load', async () => {
    mockFail = true;
    mockSubs = [{ id: 's1', status: 'submitted', name: 'A pin', brand: 'Disney', frontImagePath: 'a.jpg', createdAt: '2026-11-01T00:00:00Z' }];
    await render(<MySubmissionsScreen />);
    await waitFor(() => expect(screen.getByText(/Couldn’t load the photos you sent/)).toBeTruthy());
  });
});
