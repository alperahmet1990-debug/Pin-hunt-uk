// #989: every screen that photographs one pin opens PinHunt's pin camera
// (hooks/usePinCamera → FullScreenCamera), never the system camera. The
// profile photo (a selfie) and admin board scans (a whole board, #921) keep
// the system camera. Plain JS: reads source files, and the app tsconfig has
// no Node types.
const { readFileSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');

describe('which screens use the pin camera (#989)', () => {
  it.each([
    'app/add-pin.tsx',
    'app/contribute-image/[pinId].tsx',
    'app/edit-submission/[id].tsx',
    'app/admin/pin/[id].tsx',
    'app/admin/image-backfill.tsx',
  ])('%s opens the pin camera, never the system camera', (file) => {
    const src = read(file);
    expect(src).toContain('usePinCamera()');
    expect(src).not.toContain('launchCameraAsync');
    expect(src).not.toMatch(/pickSubmissionImage\(/);
  });

  it.each([
    'app/edit-profile.tsx',
    'app/admin/board-scans.tsx',
  ])('%s keeps the system camera', (file) => {
    const src = read(file);
    expect(src).toContain('launchCameraAsync');
    expect(src).not.toContain('usePinCamera');
  });

  it('the pin camera is native-only: web keeps the photo picker', () => {
    const src = read('hooks/usePinCamera.tsx');
    expect(src).toMatch(/const live = Platform\.OS !== 'web'/);
    expect(src).toMatch(/if \(source === 'library' \|\| !live\) return pickSubmissionImage\(source\)/);
  });
});
