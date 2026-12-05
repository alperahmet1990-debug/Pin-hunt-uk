import { STARTUP_TIMEOUT_MS, TimeoutError, withTimeout } from '../withTimeout';

// #892: the start-up checks must give up on a silent backend.

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('gives up after the time limit with a TimeoutError', async () => {
  const outcome = withTimeout(new Promise(() => {}), STARTUP_TIMEOUT_MS);
  jest.advanceTimersByTime(STARTUP_TIMEOUT_MS);
  await expect(outcome).rejects.toBeInstanceOf(TimeoutError);
});

it('passes through an answer that arrives in time', async () => {
  const outcome = withTimeout(Promise.resolve('ok'), STARTUP_TIMEOUT_MS);
  await expect(outcome).resolves.toBe('ok');
});

it('passes through a failure that arrives in time', async () => {
  const failure = new Error('boom');
  await expect(withTimeout(Promise.reject(failure), STARTUP_TIMEOUT_MS)).rejects.toBe(failure);
});

it('leaves no timer running once settled', async () => {
  await withTimeout(Promise.resolve(1), STARTUP_TIMEOUT_MS);
  expect(jest.getTimerCount()).toBe(0);
});
