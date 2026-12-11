// The live wiring behind the Contact us subject (#941): the installed version
// from expo-constants and the running update from expo-updates.
const mockUpdates = { isEnabled: true, isEmbeddedLaunch: false, updateId: '0a1b2c3d-4e5f-6789-abcd-ef0123456789' as string | null };
jest.mock('expo-updates', () => mockUpdates);
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.2.3' } } }));

// Load it fresh each time: the import snapshots expo-updates' values, and an
// import at the top would also be hoisted above the mocks.
function subject(): string {
  let out = '';
  jest.isolateModules(() => { out = require('@/utils/currentBuild').currentSupportSubject(); });
  return out;
}

describe('currentSupportSubject (#941)', () => {
  it('reads the installed version and the running update', () => {
    expect(subject()).toBe('PinHunt support (version 1.2.3, update 0a1b2c3)');
  });

  it('leaves the update out when running the build as shipped', () => {
    mockUpdates.isEmbeddedLaunch = true;
    expect(subject()).toBe('PinHunt support (version 1.2.3)');
    mockUpdates.isEmbeddedLaunch = false;
  });
});
