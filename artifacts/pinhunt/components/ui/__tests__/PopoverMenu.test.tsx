import { MEASURE_TIMEOUT_MS, measureAnchor } from '../PopoverMenu';

// The + menu opens from measureAnchor's result: it must always resolve, so a
// tap always opens the menu (anchored when measured, top right otherwise).
const refTo = (node: unknown) => ({ current: node }) as never;

describe('measureAnchor', () => {
  afterEach(() => jest.useRealTimers());

  it('returns the measured position', async () => {
    const node = { measureInWindow: (cb: (...n: number[]) => void) => cb(300, 50, 44, 44) };
    await expect(measureAnchor(refTo(node))).resolves.toEqual({ x: 300, y: 50, width: 44, height: 44 });
  });

  it('returns null without a node, or one that cannot be measured', async () => {
    await expect(measureAnchor(refTo(null))).resolves.toBeNull();
    await expect(measureAnchor(refTo({}))).resolves.toBeNull();
  });

  it('gives up after a short wait when the measurement never comes back', async () => {
    jest.useFakeTimers();
    const pending = measureAnchor(refTo({ measureInWindow: () => {} }));
    jest.advanceTimersByTime(MEASURE_TIMEOUT_MS);
    await expect(pending).resolves.toBeNull();
  });

  it('ignores a measurement that is not a number', async () => {
    const node = { measureInWindow: (cb: (...n: number[]) => void) => cb(NaN, NaN, 0, 0) };
    await expect(measureAnchor(refTo(node))).resolves.toBeNull();
  });
});
