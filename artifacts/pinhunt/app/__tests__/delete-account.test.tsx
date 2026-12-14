import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import DeleteAccountScreen from '../delete-account';
import { Linking } from 'react-native';
import { requestAccountDeletion } from '@/utils/deleteAccount';

let mockEmail = '';
jest.mock('@/constants/appConfig', () => ({
  get SUPPORT_EMAIL() { return mockEmail; },
  hasSupportContact: (e: string) => e.trim().length > 0,
  feedbackMailtoUrl: (e: string, subject: string) =>
    e.trim() ? `mailto:${e.trim()}?subject=${encodeURIComponent(subject)}` : null,
}));

const mockSignOut = jest.fn().mockResolvedValue(undefined);
jest.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ session: { access_token: 'tok' }, signOut: mockSignOut }),
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock('@/hooks/useColors', () => ({
  useColors: () => new Proxy({}, { get: () => '#000000' }),
}));
jest.mock('@/utils/deleteAccount', () => ({
  ...jest.requireActual('@/utils/deleteAccount'),
  requestAccountDeletion: jest.fn(),
}));

const mockRequest = requestAccountDeletion as jest.Mock;

async function setup(typed?: string) {
  const utils = await render(<DeleteAccountScreen />);
  if (typed !== undefined) await fireEvent.changeText(utils.getByLabelText('Type DELETE to confirm'), typed);
  return utils;
}

describe('DeleteAccountScreen', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('shows separate remove and stays lists', async () => {
    const { getByText } = await setup();
    expect(getByText("We'll remove")).toBeTruthy();
    expect(getByText('What stays')).toBeTruthy();
    expect(getByText(/Your collection, ISO, For Trade list and boards/)).toBeTruthy();
    expect(getByText(/Your photos on posts and messages/)).toBeTruthy();
    expect(getByText(/Submissions and photos still waiting for review/)).toBeTruthy();
    expect(getByText(/stays visible to other people, without your name/)).toBeTruthy();
    expect(getByText(/Approved catalogue photos stay in the catalogue/)).toBeTruthy();
  });

  it('states the retention periods (#1158–#1160)', async () => {
    const { getByText } = await setup();
    expect(getByText(/Trade proposals still waiting, and trade messages/)).toBeTruthy();
    expect(getByText(/Messages you sent stay visible to the other collector for 90 days, without your name, then read “Message deleted”/)).toBeTruthy();
    expect(getByText(/keep a record of finished trades \(the pins, dates and outcome, without your name\) for 12 months/)).toBeTruthy();
    expect(getByText(/Reports and moderation records are kept for 12 months/)).toBeTruthy();
    expect(getByText(/A report that has been closed is kept for 12 months after it was closed/)).toBeTruthy();
  });

  it('disables confirm until DELETE is typed', async () => {
    const { getByRole } = await setup('delete');
    expect(getByRole('button', { name: 'Delete my account' }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(getByRole('button', { name: 'Delete my account' }));
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('signs out after a successful deletion', async () => {
    mockRequest.mockResolvedValue('deleted');
    const { getByRole } = await setup('DELETE');
    const button = getByRole('button', { name: 'Delete my account' });
    expect(button.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(button);
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
    expect(mockRequest).toHaveBeenCalledWith('tok');
  });

  it('shows a retry message on failure and stays signed in', async () => {
    mockRequest.mockResolvedValue('retry');
    const { getByRole, findByText } = await setup('DELETE');
    await fireEvent.press(getByRole('button', { name: 'Delete my account' }));
    expect(await findByText(/couldn't delete your account/i)).toBeTruthy();
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(getByRole('button', { name: 'Delete my account' })).toBeTruthy();
  });

  it('explains accounts that cannot be deleted in the app', async () => {
    mockRequest.mockResolvedValue('not_allowed');
    const { getByRole, findByText } = await setup('DELETE');
    await fireEvent.press(getByRole('button', { name: 'Delete my account' }));
    expect(await findByText(/can't be deleted in the app/i)).toBeTruthy();
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it('signs out on 401', async () => {
    mockRequest.mockResolvedValue('unauthorized');
    const { getByRole } = await setup('DELETE');
    await fireEvent.press(getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
  });

  it('links to the trades list when an open trade holds deletion', async () => {
    mockRequest.mockResolvedValue('open_trade');
    const utils = await setup('DELETE');
    await fireEvent.press(utils.getByLabelText('Delete my account'));
    const link = await utils.findByLabelText('View my trades');
    await fireEvent.press(link);
    expect(mockPush).toHaveBeenCalledWith('/my-trades');
  });

  describe('not_allowed support contact', () => {
    afterEach(() => { mockEmail = ''; });

    it('does not promise support when no address is set', async () => {
      mockEmail = '';
      mockRequest.mockResolvedValue('not_allowed');
      const { getByRole, getByText, queryByText, queryByRole } = await setup('DELETE');
      await fireEvent.press(getByRole('button', { name: 'Delete my account' }));
      await waitFor(() => expect(getByText("This account can't be deleted in the app.")).toBeTruthy());
      expect(queryByText(/contact PinHunt support/i)).toBeNull();
      expect(queryByRole('link')).toBeNull();
    });

    it('shows a tappable mailto link when an address is set', async () => {
      mockEmail = 'help@example.test';
      const spy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
      mockRequest.mockResolvedValue('not_allowed');
      const { getByRole, getByText } = await setup('DELETE');
      await fireEvent.press(getByRole('button', { name: 'Delete my account' }));
      await waitFor(() => expect(getByText(/contact PinHunt support/i)).toBeTruthy());
      await fireEvent.press(getByRole('link'));
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('mailto:help@example.test'));
      spy.mockRestore();
    });
  });
});
