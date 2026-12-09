import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';
import ScanPickScreen from '../app/scan-pick';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';

// "Scan a pin" round trip (#988), with the real list and the real scanner in
// pick mode mounted together, as on device (the list stays mounted under the
// scanner's full-screen modal). Closing the scanner hands nothing back and
// leaves the list as it was; "That's it" comes back selected.
jest.setTimeout(20_000);

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockToast = jest.fn();
const mockIdentify = jest.fn();
const mockPin = (id: string, title: string, setName: string) => ({ id, title, setName, releaseYear: 2024 });
const mockResults: Record<string, ReturnType<typeof mockPin>[]> = {
  '': [mockPin('p1', 'Castle Fireworks', 'Park Icons'), mockPin('p9', 'Hades', 'Villains')],
  'dumbo blue sky': [mockPin('p2', 'Dumbo Blue Sky', 'Park Icons')],
};
let mockFilters: { query: string; setName: string | null } = { query: '', setName: null };

jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: { query: string; setName: string | null }) => {
    mockFilters = f;
    const rows = (mockResults[f.query.trim().toLowerCase()] ?? []).filter(r => !f.setName || r.setName === f.setName);
    return {
      rows, total: rows.length, catalogueTotal: 118422, loading: false, error: null,
      refresh: () => Promise.resolve(), loadSetNames: () => Promise.resolve([]),
      loadFacets: () => Promise.resolve({ sets: [], sets_truncated: false, years: [], editions: [] }),
    };
  },
}));
jest.mock('@/hooks/useOwnedPins', () => ({ useOwnedPins: () => ({ pins: [], ids: [] }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ mode: 'add' }),
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast, hide: jest.fn() }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, setStatuses: jest.fn(), markViewed: jest.fn(), getEntry: () => undefined }),
}));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({ useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: null }), useSignedInUserId: () => null }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAdmin: false, isAppCreator: false, isContributor: false, loading: false }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [{ id: 'p2', title: 'Dumbo Blue Sky', collection: 'Park Icons' }], repository: null }),
}));
jest.mock('@/components/QuickAddSheet', () => ({ QuickAddSheet: () => null }));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///photo.jpg', width: 3024, height: 3024, mimeType: 'image/jpeg' }] })),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///small.jpg', width: 1024, height: 1024, base64: 'small' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('@/utils/identifyPin', () => ({
  identifyPin: (...args: unknown[]) => mockIdentify(...args),
  recordScanOutcome: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockIdentify.mockResolvedValue({
    matches: [{ pinId: 'p2', confidence: 81, reasoning: 'Blue sky and ears' }],
    imageInsights: null,
    scanId: 'scan-1',
  });
});
beforeEach(() => saveAiPhotoConsent(null));

/** The list, with the scanner opened over it from its camera button. */
async function openScannerOverList() {
  const view = await render(<BrowseCatalogueScreen />);
  await fireEvent.press(screen.getByLabelText('Castle Fireworks'));
  expect(screen.getByText('1 selected')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Scan a pin' }));
  expect(mockPush).toHaveBeenCalledWith('/scan-pick');
  await view.rerender(<><BrowseCatalogueScreen /><ScanPickScreen /></>);
  return view;
}

describe('Scan a pin: list and scanner together (#988)', () => {
  it('closing the scanner after a scan hands nothing back: search and selection unchanged', async () => {
    const view = await openScannerOverList();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: 'Close scanner' }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    // The scanner goes away; the list is as it was before it opened.
    await view.rerender(<BrowseCatalogueScreen />);
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.getByLabelText('Search pins, sets or Pin & Pop ID')).toBeTruthy();
    expect(mockFilters).toMatchObject({ query: '', setName: null });
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('"That\'s it" comes back to the list with the pin searched and selected', async () => {
    const view = await openScannerOverList();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    await view.rerender(<BrowseCatalogueScreen />);
    expect(screen.getByLabelText('Search: Dumbo Blue Sky. Tap to change')).toBeTruthy();
    await waitFor(() => expect(mockFilters).toMatchObject({ query: 'Dumbo Blue Sky', setName: null }), { timeout: 2000 });
    expect(mockToast).toHaveBeenCalledWith({ message: 'Selected Dumbo Blue Sky' });
  });
});
