import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import PhotoCopiesScreen, { copiesSummary, type CopiesStatus } from '../app/admin/photo-copies';

jest.setTimeout(20_000);

// Admin → Small Photo Copies (#40): make the 256/512 px copies of photos
// published before copies existed.
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

const idle: CopiesStatus = { running: false, total: null, checked: 0, made: 0, skipped: 0, failed: 0, startedAt: null, finishedAt: null, error: null };
const done: CopiesStatus = { ...idle, total: 1234, checked: 1234, made: 1200, skipped: 30, failed: 4, startedAt: 'a', finishedAt: 'b' };

describe('copiesSummary', () => {
  it('says nothing before a run, progress during it, and the outcome after', () => {
    expect(copiesSummary(idle)).toBeNull();
    expect(copiesSummary({ ...idle, running: true, total: 1234, checked: 50, made: 40 })).toBe('Working: 50 of 1,234 checked, 40 made.');
    expect(copiesSummary(done)).toBe("Done: 1,200 made, 30 already had them, 4 couldn't be read.");
    expect(copiesSummary({ ...done, failed: 0 })).toBe('Done: 1,200 made, 30 already had them.');
    expect(copiesSummary({ ...done, error: 'pins: timeout' })).toBe('Stopped early: pins: timeout');
  });
});

describe('PhotoCopiesScreen', () => {
  const fetchMock = jest.fn();
  let serverStatus: CopiesStatus;
  beforeEach(() => {
    serverStatus = idle;
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        serverStatus = { ...idle, running: true, total: 1234, startedAt: 'a' };
        return Promise.resolve({ ok: true, status: 202, json: () => Promise.resolve({ started: true, status: serverStatus }) });
      }
      // The run finishes by the next check.
      if (serverStatus.running) serverStatus = done;
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ photos: 1234, status: serverStatus }) });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => { jest.useRealTimers(); });

  it('shows how many pins have a photo, starts a run, and reports when it is done', async () => {
    jest.useFakeTimers();
    await render(<PhotoCopiesScreen />);
    expect(await screen.findByText('1,234 pins have a catalogue photo.')).toBeTruthy();
    expect(screen.queryByTestId('photo-copies-status')).toBeNull();

    await fireEvent.press(screen.getByTestId('photo-copies-run'));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/admin/catalogue-thumbs/run'), expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByText('Making copies…')).toBeTruthy();

    expect(screen.getByTestId('photo-copies-status').props.children).toBe('Working: 0 of 1,234 checked, 0 made.');

    // The screen checks again a few seconds later; the run has finished by then.
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(await screen.findByText("Done: 1,200 made, 30 already had them, 4 couldn't be read.")).toBeTruthy();
    expect(screen.getByText('Make copies')).toBeTruthy();
  });

  it('shows the server refusal', async () => {
    fetchMock.mockImplementation(() => Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({ error: 'App Creator access required' }) }));
    await render(<PhotoCopiesScreen />);
    expect(await screen.findByText('App Creator access required')).toBeTruthy();
  });
});
