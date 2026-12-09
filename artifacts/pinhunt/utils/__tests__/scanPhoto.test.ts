import * as ImageManipulator from 'expo-image-manipulator';
import { prepareScanPhoto, scanTargetSize, SCAN_JPEG_QUALITY, SCAN_MAX_EDGE } from '../scanPhoto';

// UX-050 (#114): scan photos are shrunk before upload.
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///out.jpg', width: 1, height: 1, base64: 'b64' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
const manipulate = ImageManipulator.manipulateAsync as jest.Mock;

beforeEach(() => manipulate.mockClear());

describe('scanTargetSize', () => {
  it('caps the longest edge at 1024 and keeps the aspect ratio', () => {
    expect(SCAN_MAX_EDGE).toBe(1024);
    expect(scanTargetSize(4032, 3024)).toEqual({ width: 1024, height: 768 });
    expect(scanTargetSize(3024, 4032)).toEqual({ width: 768, height: 1024 });
    expect(scanTargetSize(3024, 3024)).toEqual({ width: 1024, height: 1024 });
  });

  it('never enlarges a small photo, and leaves an unknown size alone', () => {
    expect(scanTargetSize(800, 600)).toBeNull();
    expect(scanTargetSize(1024, 1024)).toBeNull();
    expect(scanTargetSize(undefined, 600)).toBeNull();
    expect(scanTargetSize(0, 0)).toBeNull();
  });
});

describe('prepareScanPhoto (native)', () => {
  it('resizes a large landscape photo by width and re-encodes as JPEG 0.8', async () => {
    await expect(prepareScanPhoto('file:///in.heic', 4032, 3024)).resolves.toEqual({ base64: 'b64', mimeType: 'image/jpeg' });
    expect(manipulate).toHaveBeenCalledWith(
      'file:///in.heic',
      [{ resize: { width: 1024 } }],
      { compress: SCAN_JPEG_QUALITY, format: 'jpeg', base64: true },
    );
    expect(SCAN_JPEG_QUALITY).toBe(0.8);
  });

  it('resizes a portrait photo by height', async () => {
    await prepareScanPhoto('file:///in.jpg', 3024, 4032);
    expect(manipulate.mock.calls[0][1]).toEqual([{ resize: { height: 1024 } }]);
  });

  it('only re-encodes a photo that is already small', async () => {
    await prepareScanPhoto('file:///in.jpg', 900, 900);
    expect(manipulate.mock.calls[0][1]).toEqual([]);
  });

  it('fails rather than sending nothing when encoding gives no data', async () => {
    manipulate.mockResolvedValueOnce({ uri: 'file:///out.jpg', width: 1, height: 1 });
    await expect(prepareScanPhoto('file:///in.jpg', 900, 900)).rejects.toThrow('Photo could not be encoded');
  });
});

// #924: board scans pass a larger edge so each pin's crop keeps enough detail;
// the single-pin scan keeps SCAN_MAX_EDGE.
describe('maxEdge (board scans)', () => {
  it('scanTargetSize uses SCAN_MAX_EDGE by default and respects a 4000 px edge', () => {
    expect(scanTargetSize(6000, 4500)).toEqual(scanTargetSize(6000, 4500, SCAN_MAX_EDGE));
    expect(scanTargetSize(6000, 4500, 4000)).toEqual({ width: 4000, height: 3000 });
    expect(scanTargetSize(3000, 6000, 4000)).toEqual({ width: 2000, height: 4000 });
    expect(scanTargetSize(4000, 3000, 4000)).toBeNull();
  });

  it('prepareScanPhoto resizes to 4000 px when asked, and keeps SCAN_MAX_EDGE by default', async () => {
    await prepareScanPhoto('file:///board.jpg', 6000, 4500, 4000);
    expect(manipulate.mock.calls[0][1]).toEqual([{ resize: { width: 4000 } }]);
    await prepareScanPhoto('file:///pin.jpg', 6000, 4500);
    expect(manipulate.mock.calls[1][1]).toEqual([{ resize: { width: SCAN_MAX_EDGE } }]);
  });

  it('leaves a 3000 x 4000 photo at full size for a board but shrinks it for one pin', async () => {
    await prepareScanPhoto('file:///board.jpg', 3000, 4000, 4000);
    expect(manipulate.mock.calls[0][1]).toEqual([]);
    await prepareScanPhoto('file:///pin.jpg', 3000, 4000);
    expect(manipulate.mock.calls[1][1]).toEqual([{ resize: { height: SCAN_MAX_EDGE } }]);
  });
});
