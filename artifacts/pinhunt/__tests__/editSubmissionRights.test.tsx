import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import EditSubmissionScreen from '../app/edit-submission/[id]';
import { RIGHTS_TEXT } from '@/components/RightsCheck';

// #701: a replacement photo needs the same rights tick as Add Pin before
// Save Draft or Submit for Review do anything; with no new photo, no tick.

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'sub-1' }),
  useRouter: () => ({ replace: mockReplace, back: jest.fn(), push: jest.fn() }),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/lib/supabase', () => ({
  supabase: { storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://signed.test/front.jpg' } }) }) } },
}));
const mockPick = jest.fn();
jest.mock('@/utils/submissionImage', () => ({ pickSubmissionImage: (...a: unknown[]) => mockPick(...a) }));

const mockRepo = {
  getPinSubmission: jest.fn(),
  updatePinSubmission: jest.fn(async () => undefined),
  uploadSubmissionFrontImage: jest.fn(async () => undefined),
  uploadSubmissionBackImage: jest.fn(async () => undefined),
  submitPinForReview: jest.fn(async () => undefined),
};
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockRepo }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockRepo.getPinSubmission.mockResolvedValue({
    id: 'sub-1', status: 'needs_changes', proposedName: 'Castle Fireworks', brand: 'Disney',
    characterNames: null, seriesName: null, releaseLocation: null, releaseYear: null,
    editionType: 'unknown', editionSize: null, facNumber: null, sku: null, notes: null,
    frontImagePath: 'user-1/sub-1/front.jpg', backImagePath: null, reviewerNotes: null,
  });
  mockPick.mockResolvedValue({ uri: 'file:///new.jpg', base64: 'bmV3' });
});

describe('Edit submission: rights tick for a replacement photo (#701)', () => {
  it('needs no tick when no new photo was chosen', async () => {
    await render(<EditSubmissionScreen />);
    await screen.findByDisplayValue('Castle Fireworks');
    expect(screen.queryByLabelText(RIGHTS_TEXT)).toBeNull();
    await fireEvent.press(screen.getByText('Submit for Review'));
    await waitFor(() => expect(mockRepo.submitPinForReview).toHaveBeenCalledWith('sub-1'));
    expect(mockRepo.uploadSubmissionFrontImage).not.toHaveBeenCalled();
  }, 20_000);

  it.each([
    ['front', 'Library', 0, 'uploadSubmissionFrontImage'],
    ['back', 'Library', 1, 'uploadSubmissionBackImage'],
  ] as const)('keeps Save and Submit disabled for a new %s photo until the tick is given', async (_side, label, index, upload) => {
    await render(<EditSubmissionScreen />);
    await screen.findByDisplayValue('Castle Fireworks');
    await fireEvent.press(screen.getAllByText(label)[index]);
    const tick = await screen.findByLabelText(RIGHTS_TEXT);
    expect(screen.getByTestId('edit-rights-needed')).toBeTruthy();

    await fireEvent.press(screen.getByText('Save Draft'));
    await fireEvent.press(screen.getByText('Submit for Review'));
    expect(mockRepo.updatePinSubmission).not.toHaveBeenCalled();
    expect(mockRepo[upload]).not.toHaveBeenCalled();
    expect(mockRepo.submitPinForReview).not.toHaveBeenCalled();

    await fireEvent.press(tick);
    expect(screen.queryByTestId('edit-rights-needed')).toBeNull();
    await fireEvent.press(screen.getByText('Submit for Review'));
    await waitFor(() => expect(mockRepo.submitPinForReview).toHaveBeenCalledWith('sub-1'));
    expect(mockRepo[upload]).toHaveBeenCalledWith('sub-1', 'bmV3');
  });

  it('asks again when another new photo is picked after ticking', async () => {
    await render(<EditSubmissionScreen />);
    await screen.findByDisplayValue('Castle Fireworks');
    await fireEvent.press(screen.getAllByText('Library')[0]);
    await fireEvent.press(await screen.findByLabelText(RIGHTS_TEXT));
    expect(screen.queryByTestId('edit-rights-needed')).toBeNull();
    await fireEvent.press(screen.getAllByText('Library')[1]);
    await screen.findByTestId('edit-rights-needed');
  });
});
