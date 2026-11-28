import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import PostDetailScreen from '../community/post/[id]';

// UXR-25 (#691): reporting a post or comment uses the in-app ReportContentSheet
// (Alert.alert callbacks don't run on Expo web).
const mockShow = jest.fn();
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockShow, hide: jest.fn() }) }));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'p1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useFocusEffect: (cb: () => void) => { const React = require('react'); React.useEffect(cb, []); },
  Stack: { Screen: (props: { options?: { headerRight?: () => React.ReactNode } }) => (props.options?.headerRight ? props.options.headerRight() : null) },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/hooks/useColors', () => ({ useColors: () => new Proxy({}, { get: () => '#000000' }) }));
jest.mock('@/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: false }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => ({ blockedIds: new Set(), isBlocked: () => false }) }));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: { isAdmin: false } }) }));
let mockRepo: Record<string, jest.Mock>;
jest.mock('@/hooks/useCommunity', () => ({ useCommunity: () => ({ repo: mockRepo, userId: 'me' }) }));

const post = {
  id: 'p1', authorId: 'other', postType: 'discussion', title: 'Hello', body: 'Body text',
  createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-01T10:00:00Z', photos: [], authorProfile: { username: 'other' },
};
const comment = {
  id: 'c1', postId: 'p1', authorId: 'someone', body: 'A comment',
  createdAt: '2026-11-01T11:00:00Z', authorProfile: { username: 'someone' },
};

function makeRepo(over: Record<string, jest.Mock> = {}) {
  return {
    getCommunityPost: jest.fn().mockResolvedValue(post),
    getPostComments: jest.fn().mockResolvedValue([comment]),
    hasReportedPost: jest.fn().mockResolvedValue(false),
    getMyReportedCommentIds: jest.fn().mockResolvedValue([]),
    reportCommunityPost: jest.fn().mockResolvedValue(undefined),
    reportPostComment: jest.fn().mockResolvedValue(undefined),
    ...over,
  };
}

describe('Post detail: in-app report sheet', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRepo = makeRepo();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });

  it('reporting a post sends the chosen reason once and shows a toast', async () => {
    const { findByTestId, findByText, findByLabelText, queryByText } = await render(<PostDetailScreen />);
    await fireEvent.press(await findByTestId('report-post-button'));
    expect(await findByText('Report post')).toBeTruthy();
    await fireEvent.press(await findByLabelText('Scam or fraud'));
    await fireEvent.press(await findByText('Send report'));
    await waitFor(() => expect(mockRepo.reportCommunityPost).toHaveBeenCalledTimes(1));
    expect(mockRepo.reportCommunityPost).toHaveBeenCalledWith('p1', 'me', 'Scam or fraud');
    expect(mockShow).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('post') }));
    await waitFor(() => expect(queryByText('Send report')).toBeNull());
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('reporting a comment sends the chosen reason', async () => {
    const { findByTestId, findByText, findByLabelText } = await render(<PostDetailScreen />);
    await fireEvent.press(await findByTestId('report-comment-button'));
    expect(await findByText('Report comment')).toBeTruthy();
    await fireEvent.press(await findByLabelText('Spam'));
    await fireEvent.press(await findByText('Send report'));
    await waitFor(() => expect(mockRepo.reportPostComment).toHaveBeenCalledTimes(1));
    expect(mockRepo.reportPostComment).toHaveBeenCalledWith('c1', 'me', 'Spam');
    expect(mockRepo.reportCommunityPost).not.toHaveBeenCalled();
    expect(mockShow).toHaveBeenCalled();
  });

  it('Send report is disabled until a reason is chosen', async () => {
    const { findByTestId, findByText } = await render(<PostDetailScreen />);
    await fireEvent.press(await findByTestId('report-post-button'));
    await fireEvent.press(await findByText('Send report'));
    expect(mockRepo.reportCommunityPost).not.toHaveBeenCalled();
  });

  it('an already-reported post shows an inline note and no reasons', async () => {
    mockRepo = makeRepo({ hasReportedPost: jest.fn().mockResolvedValue(true) });
    const { findByTestId, findByText, queryByText } = await render(<PostDetailScreen />);
    await waitFor(() => expect(mockRepo.hasReportedPost).toHaveBeenCalled());
    await fireEvent.press(await findByTestId('report-post-button'));
    expect(await findByTestId('report-already-reported')).toBeTruthy();
    expect(await findByText(/already reported this post/)).toBeTruthy();
    expect(queryByText('Send report')).toBeNull();
    expect(mockRepo.reportCommunityPost).not.toHaveBeenCalled();
  });

  it('an already-reported comment shows the note, and a report just sent cannot be sent twice', async () => {
    const { findByTestId, findByText, findByLabelText } = await render(<PostDetailScreen />);
    await fireEvent.press(await findByTestId('report-comment-button'));
    await fireEvent.press(await findByLabelText('Other'));
    await fireEvent.press(await findByText('Send report'));
    await waitFor(() => expect(mockRepo.reportPostComment).toHaveBeenCalledTimes(1));
    await fireEvent.press(await findByTestId('report-comment-button'));
    expect(await findByText(/already reported this comment/)).toBeTruthy();
    expect(mockRepo.reportPostComment).toHaveBeenCalledTimes(1);
  });

  it('keeps the sheet open and shows the error when the report fails', async () => {
    mockRepo = makeRepo({ reportCommunityPost: jest.fn().mockRejectedValue(new Error('boom')) });
    const { findByTestId, findByText, findByLabelText } = await render(<PostDetailScreen />);
    await fireEvent.press(await findByTestId('report-post-button'));
    await fireEvent.press(await findByLabelText('Spam'));
    await fireEvent.press(await findByText('Send report'));
    expect(await findByText('boom')).toBeTruthy();
    expect(mockShow).not.toHaveBeenCalled();
  });
});
