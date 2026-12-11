import React from 'react';
import { Image } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BulkImageBatchScreen, { editionFromListing, newPinParams } from '../app/admin/bulk-images/[batchId]';
import { UNDO_MS } from '@/components/admin/bulkMatcher';

// The first render loads the whole screen cold; CI runners can take over 5 s (as adminBoardScan.test.tsx).
jest.setTimeout(20_000);

// Admin Bulk Image Matcher: Check cards by default (adminBulkCheck.test.tsx),
// or one photo at a time from the header: say Yes to the suggested match and
// move on to the next photo. A Yes is sent at once and Undo takes it back; a draft's "Yes, this" is held for its Undo bar.
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ batchId: 'batch-1' }),
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

/** Let the Undo bar run out (a held draft Yes is then sent). */
const passUndo = () => act(async () => { jest.advanceTimersByTime(UNDO_MS); });
afterEach(() => { jest.useRealTimers(); });
jest.mock('@/utils/bulkImageUpload', () => ({ filesToUploads: () => [], pickPhotos: async () => [], uploadAll: async () => {} }));

const item = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'suggested', failed_stage: null, error: null, original_filename: `${id}.jpg`,
  originalUrl: `https://signed/${id}.jpg`, cleanedUrl: null, top_confidence: 91, match_band: 'confident',
  matched_pinhunt_id: null, matchedTitle: null, topCandidate: { pinhuntId: `PHUK-${id}`, title }, pixian_calls: 0,
  published_image_url: null, ...extra,
});

const batch = {
  batch: { id: 'batch-1', title: 'Paris haul', supplier_name: 'PinHunt team', permission_public_display: true },
  summary: {
    total: 2, awaitingMatching: 0, awaitingReview: 2, confirmed: 0, cleaned: 0, awaitingPublish: 0, published: 0,
    counts: { uploaded: 0, matching: 0, suggested: 2, unmatched: 0, flagged: 0, skipped: 0, confirmed: 0, cleaning: 0, cleaned: 0, published: 0, failed: 0 },
    failedByStage: {},
  },
  running: { match: false, clean: false },
  paused: {},
  services: { matching: true, pixian: true },
  items: [item('a', 'Castle Mickey'), item('b', 'Minnie Macaron')],
};

const detail = (id: string, title: string) => ({
  item: {
    ...item(id, title), match_verified: true, review_notes: null,
    candidates: [
      { pinhuntId: `PHUK-${id}`, title, collection: 'Paris 2026', brand: 'Disneyland Paris', edition: null, characters: ['Mickey Mouse'], imageUrl: null, confidence: 91, reasoning: 'Same castle' },
      { pinhuntId: `PHUK-${id}2`, title: `${title} (LE)`, collection: 'Paris 2026', brand: 'Disneyland Paris', edition: 'LE 500', characters: [], imageUrl: null, confidence: 40, reasoning: '' },
    ],
  },
  pinAndPop: { [`PHUK-${id}`]: { externalId: '123', imageUrl: 'https://pinandpop.example/123.jpg' } },
});

/** Opens the batch in the one-at-a-time view (the older tests' layout; Quick review is the default). */
async function openScreen() {
  await render(<BulkImageBatchScreen />);
  await fireEvent.press(await screen.findByText('One at a time'));
}

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => {
    const body = url.endsWith('/batches/batch-1') ? batch
      : url.endsWith('/items/a') ? detail('a', 'Castle Mickey')
      : url.endsWith('/items/b') ? detail('b', 'Minnie Macaron')
      : { status: 'confirmed' };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

describe('admin bulk image matcher', () => {
  it('shows the dashboard and the best match beside the uploaded photo, with the Pin & Pop reference labelled admin-only', async () => {
    await openScreen();
    expect(await screen.findByText('Castle Mickey')).toBeTruthy();
    expect(screen.getByText('Check 2')).toBeTruthy();
    expect(screen.getByText(/Confident · 91%/)).toBeTruthy();
    expect(screen.getByText(/Pin & Pop reference #123 · admin only/)).toBeTruthy();
    // Opening the batch resumes background work.
    expect(fetchMock.mock.calls.some(([u, init]) => String(u).endsWith('/batches/batch-1/process') && init?.method === 'POST')).toBe(true);
  });

  it('says yes to the suggested match, moves on and sends it at once, with Undo', async () => {
    jest.useFakeTimers();
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText('Yes, this'));
    expect(await screen.findByText('Minnie Macaron')).toBeTruthy();
    expect(screen.getByText('1 confirmed')).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/items/a/confirm'))).toBe(true));
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/items/a/confirm'));
    expect(JSON.parse(call![1].body)).toMatchObject({ pinhuntId: 'PHUK-a' });
  });

  it('Undo in One at a time takes the Yes back on the server', async () => {
    jest.useFakeTimers();
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText('Yes, this'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/items/a/confirm'))).toBe(true));
    await fireEvent.press(screen.getByLabelText('Undo: put the 1 photo back'));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u, i]) => String(u).endsWith('/batches/batch-1/unconfirm') && i?.method === 'POST');
      expect(JSON.parse(String(call![1].body))).toEqual({ itemIds: ['a'] });
    });
  });

  it('Not this pin moves on without answering', async () => {
    jest.useFakeTimers();
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText('Not this pin'));
    expect(await screen.findByText('Minnie Macaron')).toBeTruthy();
    await passUndo();
    expect(fetchMock.mock.calls.some(([u, i]) => /\/items\/a\//.test(String(u)) && i?.method === 'POST')).toBe(false);
  });

  it('can say yes to an alternative candidate instead', async () => {
    jest.useFakeTimers();
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText('2. Castle Mickey (LE)'));
    await fireEvent.press(screen.getByText('Yes, candidate 2'));
    await passUndo();
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/items/a/confirm'));
      expect(JSON.parse(call![1].body)).toMatchObject({ pinhuntId: 'PHUK-a2' });
    });
  });
});

describe('match again', () => {
  it('sends the photo back to be matched and moves on to the next', async () => {
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText('Match again'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith('/items/a/rematch') && i?.method === 'POST')).toBe(true));
    // The next photo in the queue is shown.
    expect(await screen.findByText('Minnie Macaron')).toBeTruthy();
  });
});

describe('crop & clean (pin photographed on a board)', () => {
  it('sends the box drawn around the pin, as fractions of the photo', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800));
    const cleaned = item('c', 'Chez Remy Restaurant Sign', {
      status: 'cleaned', cleanedUrl: 'https://signed/c-clean.jpg', matched_pinhunt_id: 'PHUK-10080740',
      matchedTitle: 'Chez Remy Restaurant Sign', pixian_calls: 2,
    });
    const withCleaned = { ...batch, items: [cleaned] };
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? withCleaned : { status: 'confirmed' }),
    }));

    await openScreen();
    await fireEvent.press(await screen.findByText(/^Publish \d/));
    await fireEvent.press(await screen.findByLabelText('Crop & clean'));
    const surface = await screen.findByTestId('crop-surface');

    // The photo is shown at 1000x800 scaled to fit; read the scale back from the layout.
    const frame = surface.parent!;
    const width = (frame.props.style as { width: number }).width;
    const height = (frame.props.style as { height: number }).height;
    await fireEvent(surface, 'responderGrant', { nativeEvent: { locationX: width * 0.25, locationY: height * 0.2 } });
    await fireEvent(surface, 'responderMove', { nativeEvent: { locationX: width * 0.75, locationY: height * 0.9 } });
    const buttons = screen.getAllByText('Crop & clean');
    await fireEvent.press(buttons[buttons.length - 1]);

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/items/c/crop'));
      expect(call).toBeTruthy();
      const { box } = JSON.parse(call![1].body);
      expect(box.map((n: number) => Math.round(n * 100) / 100)).toEqual([0.25, 0.2, 0.75, 0.9]);
    });
  });
});

describe('editing a saved crop (like a board scan\'s box)', () => {
  const cleaned = item('c', 'Chez Remy Restaurant Sign', {
    status: 'cleaned', cleanedUrl: 'https://signed/c-clean.jpg', matched_pinhunt_id: 'PHUK-10080740',
    matchedTitle: 'Chez Remy Restaurant Sign', pixian_calls: 2, originalUrl: 'https://signed/c-cropped.jpg',
  });
  const serve = (crop: unknown) => fetchMock.mockImplementation((url: string) => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? { ...batch, items: [cleaned] }
      : url.endsWith('/items/c') ? { item: cleaned, crop }
      : { status: 'confirmed' }),
  }));
  const cropCall = () => fetchMock.mock.calls.find(([u]) => String(u).endsWith('/items/c/crop'));
  const openCrop = async () => {
    await openScreen();
    await fireEvent.press(await screen.findByText(/^Publish \d/));
    await fireEvent.press(await screen.findByLabelText('Crop & clean'));
  };

  beforeEach(() => { jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800)); });

  it('opens on the first upload with the saved box and its corner handles; unchanged, it can\'t be saved', async () => {
    serve({ sourceUrl: 'https://signed/c-original.jpg', box: [0.3, 0.3, 0.6, 0.7], saved: true });
    await openCrop();
    expect(await screen.findByText('Edit the crop')).toBeTruthy();
    expect(screen.getByLabelText('Drag the bottom-right corner')).toBeTruthy();
    expect(screen.getByLabelText('Move the crop')).toBeTruthy();
    expect(screen.getByText(/This is the crop now/)).toBeTruthy();
    // The first upload is shown, not the last crop.
    expect(Image.getSize).toHaveBeenCalledWith('https://signed/c-original.jpg', expect.any(Function), expect.any(Function));
    await fireEvent.press(screen.getByText('Save crop & clean'));
    expect(cropCall()).toBeUndefined();
  });

  it('widens the crop to the whole photo and sends it as drawn on the first upload', async () => {
    serve({ sourceUrl: 'https://signed/c-original.jpg', box: [0.3, 0.3, 0.6, 0.7], saved: true });
    await openCrop();
    await fireEvent.press(await screen.findByText('Whole photo'));
    expect(screen.getByText('Undo changes')).toBeTruthy();
    await fireEvent.press(screen.getByText('Save crop & clean'));
    await waitFor(() => expect(cropCall()).toBeTruthy());
    expect(JSON.parse(cropCall()![1].body)).toEqual({ box: [0, 0, 1, 1], on: 'source' });
  });

  it('a newly drawn box replaces the saved one', async () => {
    serve({ sourceUrl: 'https://signed/c-original.jpg', box: [0.3, 0.3, 0.6, 0.7], saved: true });
    await openCrop();
    const surface = await screen.findByTestId('crop-surface');
    const frame = surface.parent!;
    const { width, height } = frame.props.style as { width: number; height: number };
    await fireEvent(surface, 'responderGrant', { nativeEvent: { locationX: width * 0.1, locationY: height * 0.1 } });
    await fireEvent(surface, 'responderMove', { nativeEvent: { locationX: width * 0.5, locationY: height * 0.6 } });
    await fireEvent.press(screen.getByText('Save crop & clean'));
    await waitFor(() => expect(cropCall()).toBeTruthy());
    const { box, on } = JSON.parse(cropCall()![1].body);
    expect(on).toBe('source');
    expect(box.map((n: number) => Math.round(n * 100) / 100)).toEqual([0.1, 0.1, 0.5, 0.6]);
  });

  it('says why a box drawn too small can\'t be saved', async () => {
    serve({ sourceUrl: 'https://signed/c-original.jpg', box: [0.3, 0.3, 0.6, 0.7], saved: true });
    await openCrop();
    const surface = await screen.findByTestId('crop-surface');
    const { width, height } = surface.parent!.props.style as { width: number; height: number };
    await fireEvent(surface, 'responderGrant', { nativeEvent: { locationX: width * 0.1, locationY: height * 0.1 } });
    await fireEvent(surface, 'responderMove', { nativeEvent: { locationX: width * 0.15, locationY: height * 0.5 } });
    expect(screen.getByText(/The box is too small/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Save crop & clean'));
    expect(cropCall()).toBeUndefined();
  });

  it('starts from the describe box on a photo never cropped, and it can be saved as it is', async () => {
    serve({ sourceUrl: 'https://signed/c-original.jpg', box: [0.2, 0.2, 0.8, 0.8], saved: false });
    await openCrop();
    expect(await screen.findByText('Crop to the pin')).toBeTruthy();
    expect(await screen.findByLabelText('Drag the top-left corner')).toBeTruthy();
    const buttons = screen.getAllByText('Crop & clean');
    await fireEvent.press(buttons[buttons.length - 1]);
    await waitFor(() => expect(cropCall()).toBeTruthy());
    expect(JSON.parse(cropCall()![1].body)).toEqual({ box: [0.2, 0.2, 0.8, 0.8], on: 'source' });
  });
});

describe('sets and the accuracy check', () => {
  const serve = (b: unknown, other: (url: string) => unknown = () => ({ status: 'confirmed' })) => fetchMock.mockImplementation((url: string) => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? b : url.includes('/items/') ? detail('a', 'Castle Mickey') : other(url)),
  }));
  const posted = (suffix: string) => fetchMock.mock.calls.find(([u, init]) => String(u).endsWith(suffix) && init?.method === 'POST');

  it('names the batch\'s set, sent to the server and searched first', async () => {
    serve(batch, (url) => (url.endsWith('/sets') ? { sets: ['Beauty and the Beast'], rematching: 2 } : { status: 'confirmed' }));
    await openScreen();
    expect(await screen.findByText(/No set yet/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Name the set'));
    await fireEvent.changeText(screen.getByPlaceholderText(/separate several with commas/), 'Beauty and the Beast');
    await fireEvent.press(screen.getByText('Save sets'));
    await waitFor(() => expect(posted('/batches/batch-1/sets')).toBeTruthy());
    expect(JSON.parse(String(posted('/batches/batch-1/sets')![1].body))).toEqual({ sets: 'Beauty and the Beast' });
    expect(await screen.findByText(/Matching 2 photos again with these sets searched first/)).toBeTruthy();
  });

  it('shows the batch\'s sets, and offers the check once photos are confirmed, with the last result and misses', async () => {
    const withAnswers = {
      ...batch,
      batch: { ...batch.batch, stats: {
        setHints: ['Beauty and the Beast'],
        accuracy: {
          at: '2026-11-28T18:00:00Z', checked: 10, top1: 8, top5: 9, errors: 0,
          misses: [{ itemId: 'b', filename: 'wardrobe.jpg', expected: { pinhuntId: 'PHUK-2', title: 'Wardrobe' }, got: { pinhuntId: 'PHUK-9', title: 'Madame Armoire', confidence: 62 }, rank: 2 }],
        },
      } },
      items: [item('a', 'Castle Mickey', { status: 'confirmed', matched_pinhunt_id: 'PHUK-a' }), item('b', 'Minnie Macaron')],
    };
    serve(withAnswers, (url) => (url.endsWith('/accuracy') ? { started: true, checking: 1 } : { status: 'confirmed' }));
    await openScreen();
    expect(await screen.findByText('Searched first: Beauty and the Beast')).toBeTruthy();
    expect(screen.getByText(/right first 8 of 10 \(80%\), in the top 5 9 \(90%\)/)).toBeTruthy();
    expect(screen.getByText(/wardrobe.jpg: you chose Wardrobe — matching put Madame Armoire \(62%\) first; yours came #2/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Accuracy check (1)'));
    await waitFor(() => expect(posted('/batches/batch-1/accuracy')).toBeTruthy());
  });

  it('hides the check until a photo is confirmed', async () => {
    await openScreen();
    await screen.findByText('Castle Mickey');
    expect(screen.queryByText(/Accuracy check/)).toBeNull();
  });
});

describe('which pin is it? (look-alikes and sets)', () => {
  const pick = (id: string, title: string, collection = 'Beauty and the Beast') =>
    ({ pinhuntId: id, title, collection, brand: 'Disney', edition: null, characters: [], imageUrl: `https://img/${id}.jpg` });
  const picks = {
    sets: ['Beauty and the Beast'],
    lookalikes: [pick('PHUK-7', 'Wardrobe'), pick('PHUK-8', 'Madame Armoire')],
    pinAndPop: {}, pictureIndex: true,
  };
  const page = (offset: number) => ({
    results: offset === 0 ? [pick('PHUK-1', 'Lumiere'), pick('PHUK-2', 'Cogsworth')] : [pick('PHUK-3', 'Chip')],
    pinAndPop: {}, total: 3, more: offset === 0,
  });
  beforeEach(() => {
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      const body = u.endsWith('/batches/batch-1') ? batch
        : u.endsWith('/items/a/picks') ? picks
        : u.includes('/search?set=') ? page(Number(/offset=(\d+)/.exec(u)?.[1] ?? 0))
        : u.endsWith('/items/a') ? detail('a', 'Castle Mickey')
        : u.endsWith('/items/b') ? detail('b', 'Minnie Macaron')
        : { status: 'confirmed' };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
  });
  const confirmBody = () => {
    const c = fetchMock.mock.calls.find(([u, init]) => String(u).endsWith('/items/a/confirm') && init?.method === 'POST');
    return c ? JSON.parse(String(c[1].body)) : null;
  };

  it('shows look-alikes as pictures; tapping one and Yes confirms it as a manual pick', async () => {
    jest.useFakeTimers();
    await openScreen();
    await screen.findByText('Castle Mickey');
    // Nothing is fetched until asked (a picture search per photo).
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/picks'))).toBe(false);
    await fireEvent.press(screen.getByText('Search'));
    await fireEvent.press(screen.getByText('Which pin is it? Look-alikes & sets'));
    expect(await screen.findByText('Looks like your pin')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Choose Wardrobe'));
    await fireEvent.press(screen.getByText('Yes, Wardrobe'));
    await passUndo();
    await waitFor(() => expect(confirmBody()).toEqual({ pinhuntId: 'PHUK-7', method: 'manual_search' }));
  });

  it('browses a set as a picture grid, a page at a time, and narrows it', async () => {
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText('Search'));
    await fireEvent.press(screen.getByText('Which pin is it? Look-alikes & sets'));
    await fireEvent.press(await screen.findByText('Beauty and the Beast'));
    expect(await screen.findByLabelText('Choose Lumiere')).toBeTruthy();
    expect(screen.getByText('2 of 3')).toBeTruthy();
    await fireEvent.press(screen.getByText('Show more'));
    expect(await screen.findByLabelText('Choose Chip')).toBeTruthy();
    expect(screen.getByLabelText('Choose Lumiere')).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText(/Narrow Beauty and the Beast/), 'cogs');
    await fireEvent.press(screen.getByText('Narrow'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('set=Beauty%20and%20the%20Beast&q=cogs&offset=0'))).toBe(true));
  });
});

describe('seller listings and Pin & Pop links', () => {
  const listingDetail = () => ({
    ...detail('a', 'Castle Mickey'),
    pinAndPop: { 'PHUK-a': { externalId: '123', imageUrl: 'https://pinandpop.example/123.jpg', pageUrl: 'https://pinandpop.com/pins/123' } },
    listing: {
      source: 'ebay_active', externalId: 'v1|1|0', url: 'https://www.ebay.co.uk/itm/1', title: 'Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin',
      itemSpecifics: { Character: ['Rapunzel'] }, photoPosition: 0,
      read: { pinName: 'Rapunzel Stained Glass Lantern', characters: ['Rapunzel'], franchise: null, year: null, editionType: 'Limited Edition', editionSize: 300, location: 'Disney Studio Store Hollywood', series: null, set: null },
      check: 'ambiguous',
      candidates: [{ pinhuntId: 'PHUK-10020206', title: 'Rapunzel Stained Glass', collection: 'Tangled', brand: 'Disney', edition: 'Limited Edition', characters: [], imageUrl: null, releaseYear: 2010, limitedEditionSize: 300, origin: 'Disney Studio Store Hollywood / Soda Fountain', score: 1.4 }],
    },
  });

  function mockWith(extra: (url: string) => unknown) {
    fetchMock.mockImplementation((url: string) => {
      const body = extra(url) ?? (url.endsWith('/batches/batch-1') ? batch : url.endsWith('/items/a') ? listingDetail() : detail('b', 'Minnie Macaron'));
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
  }

  it("shows the listing in one line, and its own catalogue pins behind More candidates, which can be confirmed", async () => {
    jest.useFakeTimers();
    mockWith(() => undefined);
    await openScreen();
    expect(await screen.findByText('Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin')).toBeTruthy();
    expect(screen.getByText('eBay ↗')).toBeTruthy();
    expect(screen.getByText('LE 300 · Disney Studio Store Hollywood')).toBeTruthy();
    expect(screen.getAllByText('Pin & Pop ↗').length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByText('More candidates (1)'));
    await fireEvent.press(screen.getByLabelText('Candidate 3: Rapunzel Stained Glass'));
    expect(screen.getAllByText(/2010 · LE 300 · Disney Studio Store Hollywood/).length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByText('Yes, candidate 3'));
    await passUndo();
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/items/a/confirm'));
      expect(JSON.parse(call![1].body)).toMatchObject({ pinhuntId: 'PHUK-10020206' });
    });
  });

  it("says when a pasted Pin & Pop pin isn't in the catalogue", async () => {
    mockWith((url) => (url.includes('/search?q=') ? { results: [], pinAndPop: {}, pinAndPopLink: { id: '999', found: false, pageUrl: 'https://pinandpop.com/pins/999' } } : undefined));
    await openScreen();
    await screen.findByText('Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin');
    await fireEvent.press(screen.getByText('Search'));
    await fireEvent.changeText(screen.getByPlaceholderText(/paste a Pin & Pop link/), 'https://pinandpop.com/pins/999');
    await fireEvent.press(screen.getByText('Go'));
    expect(await screen.findByText(/isn't linked to any catalogue pin yet/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes(encodeURIComponent('https://pinandpop.com/pins/999')))).toBe(true);
  });
});

describe('faster review and reliable publishing (#824)', () => {
  const serve = (b: unknown, other: (url: string, init?: { method?: string; body?: string }) => unknown = () => ({ status: 'confirmed' })) =>
    fetchMock.mockImplementation((url: string, init?: { method?: string; body?: string }) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? b : other(url, init)),
    }));

  it('says yes to the confident suggestions together from a grid, leaving unticked ones for review', async () => {
    jest.useFakeTimers();
    const confidentBatch = { ...batch, items: [
      item('a', 'Castle Mickey', { match_verified: true, topCandidate: { pinhuntId: 'PHUK-a', title: 'Castle Mickey', imageUrl: 'https://ref/a.jpg' } }),
      item('b', 'Minnie Macaron', { match_verified: true, topCandidate: { pinhuntId: 'PHUK-b', title: 'Minnie Macaron', imageUrl: 'https://ref/b.jpg' } }),
    ] };
    serve(confidentBatch, (url) => (url.endsWith('/items/a') ? detail('a', 'Castle Mickey') : url.endsWith('/items/b') ? detail('b', 'Minnie Macaron') : { confirmed: 1, left: 0 }));
    await openScreen();
    await fireEvent.press(await screen.findByText('Yes to all 2 confident…'));
    await fireEvent.press(screen.getByLabelText('Minnie Macaron')); // untick
    await fireEvent.press(screen.getByText('Yes to 1'));
    expect(screen.getByText('1 confirmed')).toBeTruthy();
    await passUndo();
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u, i]) => String(u).endsWith('/batches/batch-1/confirm-confident') && i?.method === 'POST');
      expect(JSON.parse(call![1].body)).toEqual({ itemIds: ['a'] });
    });
  });

  it('warns about a photo of several pins and makes Enter skip it', async () => {
    serve(batch, (url) => (url.endsWith('/items/a') ? { ...detail('a', 'Castle Mickey'), multiPin: true } : url.endsWith('/items/b') ? detail('b', 'Minnie Macaron') : { status: 'skipped' }));
    await openScreen();
    expect(await screen.findByText(/This photo shows several pins/)).toBeTruthy();
    expect(screen.getByText('Skip (Enter)')).toBeTruthy();
    expect(screen.queryByText('Yes, this')).toBeNull();
    await fireEvent.press(screen.getByText('Skip (Enter)'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith('/items/a/skip') && i?.method === 'POST')).toBe(true));
  });

  it('publishes all on the server in one request, confirming test mode, and shows its progress', async () => {
    const cleaned = (id: string) => item(id, `Pin ${id}`, { status: 'cleaned', cleanedUrl: `https://signed/${id}-c.jpg`, matched_pinhunt_id: `PHUK-${id}`, matchedTitle: `Pin ${id}` });
    const pub = { ...batch, services: { matching: true, pixian: true, pixianTestMode: true },
      publishing: { running: false, total: 3, published: 2, needsReplaceDecision: 1, failed: 0, startedAt: 'x', finishedAt: 'y', lastError: null },
      items: [cleaned('p'), cleaned('q')] };
    serve(pub, () => ({ publishing: { running: true } }));
    await openScreen();
    await fireEvent.press(await screen.findByText(/^Publish \d/));
    expect(screen.getByText(/Pixian is in test mode/)).toBeTruthy();
    expect(screen.getByText(/2 of 3 published · 1 pin has a photo already/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Publish all 2'));
    await fireEvent.press(screen.getByText('Publish all'));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u, i]) => String(u).endsWith('/batches/batch-1/publish-all') && i?.method === 'POST');
      expect(JSON.parse(call![1].body)).toEqual({ confirmTestMode: true });
    });
    // No per-photo publish requests from the browser.
    expect(fetchMock.mock.calls.some(([u]) => /\/items\/[pq]\/publish$/.test(String(u)))).toBe(false);
  });

  it('groups problems by reason, temporary ones first with their own retry', async () => {
    const failed = { ...batch, items: [
      item('x', 'X', { status: 'failed', failed_stage: 'clean', error: 'Pixian said no' }),
      item('y', 'Y', { status: 'failed', failed_stage: 'publish', error: 'Temporary error (retried): Too many connections issued to the database' }),
      item('z', 'Z', { status: 'skipped' }),
    ] };
    serve(failed, () => ({ status: 'uploaded' }));
    await openScreen();
    await fireEvent.press(await screen.findByText(/^Problems \d/));
    expect(screen.getByText('Temporary database or storage error (1)')).toBeTruthy();
    expect(screen.getByText('Pixian clean-up failed (1)')).toBeTruthy();
    expect(screen.getByText('Skipped (1)')).toBeTruthy();
    await fireEvent.press(screen.getByText('Retry these 1'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith('/items/y/retry') && i?.method === 'POST')).toBe(true));
  });

  it('groups too-small photos with "Use anyway" and Skip instead of a Retry that would only stop again', async () => {
    const small = { ...batch, items: [
      item('s', 'S', { status: 'failed', failed_stage: 'clean', error: 'Photo too small: the pin is about 300 px across, so publishing would enlarge it 3.2× and it would look soft.' }),
    ] };
    serve(small, () => ({ status: 'confirmed' }));
    await openScreen();
    await fireEvent.press(await screen.findByText(/^Problems \d/));
    expect(screen.getByText('Photo too small (would look soft) (1)')).toBeTruthy();
    expect(screen.queryByText('Retry')).toBeNull();
    expect(screen.getByText('Skip')).toBeTruthy();
    await fireEvent.press(screen.getByText('Use anyway'));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([u, i]) => String(u).endsWith('/items/s/retry') && i?.method === 'POST');
      expect(JSON.parse(call![1].body)).toEqual({ allowSmall: true });
    });
  });

  it('hides the upload box for seller batches', async () => {
    serve({ ...batch, batch: { ...batch.batch, permission_notes: 'Authorised seller ebay:sampleseller-a (authorised_sellers 1). Evidence: x' } },
      (url) => (url.includes('/items/') ? detail('a', 'Castle Mickey') : {}));
    await openScreen();
    await screen.findByText('Castle Mickey');
    await fireEvent.press(screen.getByText(/Show batch tools/));
    expect(screen.queryByText(/Drop pin photos here|Add pin photos/)).toBeNull();
  });
});

describe('create new pin from a no-match photo', () => {
  const listing = {
    source: 'ebay', externalId: '123', url: 'https://www.ebay.com/itm/123', title: 'Disney Pin Minnie Witch LE 2000 2025',
    itemSpecifics: {}, photoPosition: 0, check: 'possible_new_pin', candidates: [],
    read: { pinName: 'Witch Minnie', characters: ['Minnie Mouse'], franchise: 'Disney', year: 2025,
      editionType: 'Limited Edition', editionSize: 2000, location: 'Walt Disney World', series: 'Halloween 2025', set: null },
  };

  it('maps what the listing said to the pin editor fields', () => {
    expect(newPinParams('item-1', listing)).toEqual({
      id: 'new', bulkItemId: 'item-1', prefillTitle: 'Witch Minnie', prefillCharacters: 'Minnie Mouse', prefillYear: '2025',
      prefillEditionType: 'limited_edition', prefillEditionSize: '2000', prefillOrigin: 'Walt Disney World',
      prefillSeries: 'Halloween 2025', prefillBrand: 'Disney',
      prefillListingUrl: 'https://www.ebay.com/itm/123',
    });
    expect(newPinParams('item-2', null)).toEqual({ id: 'new', bulkItemId: 'item-2' });
    expect(editionFromListing('Limited Release', null)).toBe('limited_release');
    expect(editionFromListing(null, 500)).toBe('limited_edition');
    expect(editionFromListing('Open Edition', null)).toBe('open_edition');
    expect(editionFromListing(null, null)).toBeUndefined();
  });

  it('offers Create new pin for a no-match photo in Problems and opens the pre-filled editor', async () => {
    mockPush.mockReset();
    const none = { ...batch, items: [item('a', 'Castle Mickey', { status: 'unmatched', match_band: 'none', topCandidate: null, top_confidence: null })] };
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? none
        : url.endsWith('/batches/batch-1/drafts') ? { drafts: [], canDraft: 0, unmatched: 1 }
        : url.endsWith('/items/a') ? { item: { ...detail('a', 'x').item, status: 'unmatched', candidates: [] }, pinAndPop: {}, listing }
        : { status: 'confirmed' }),
    }));
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Problems 1'));
    expect(await screen.findByText('No match (1)')).toBeTruthy();
    await fireEvent.press(await screen.findByText('Create new pin'));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({
      pathname: '/admin/pin/[id]',
      params: expect.objectContaining({ id: 'new', bulkItemId: 'a', prefillTitle: 'Witch Minnie' }),
    })));
  });
});

describe('no match: draft pins', () => {
  const draftPin = { pinhuntId: 'PHUK-55555555', title: 'Witch Minnie', collection: 'Halloween 2025', brand: 'Disney', edition: 'limited_edition', characters: ['Minnie Mouse'], imageUrl: null, releaseYear: 2025, limitedEditionSize: 2000, origin: 'Walt Disney World' };
  const drafts = {
    unmatched: 2, canDraft: 1,
    drafts: [{
      itemId: 'a', photoUrl: 'https://signed/a.jpg', filename: 'a.jpg', listing: { title: 'Witch Minnie LE 2000', url: 'https://www.ebay.com/itm/1' },
      pin: draftPin,
      similar: [{ pinhuntId: 'PHUK-10000009', title: 'Witch Minnie 2024', collection: 'Halloween 2024', brand: 'Disney', edition: null, characters: [], imageUrl: null, releaseYear: 2024 }],
    }],
  };
  const withNoMatch = { ...batch, items: [...batch.items,
    item('n1', 'x', { status: 'unmatched', match_band: 'none', topCandidate: null, original_filename: 'witch.jpg' }),
    item('n2', 'x', { status: 'unmatched', match_band: 'none', topCandidate: null, original_filename: 'no-listing.jpg' })] };
  beforeEach(() => {
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? withNoMatch
        : url.endsWith('/batches/batch-1/drafts') ? { ...drafts, drafts: drafts.drafts.map((d) => ({ ...d, itemId: 'n1' })) }
        : url.includes('/items/') ? detail('a', 'Castle Mickey') : { status: 'approved' }),
    }));
  });
  const posted = (suffix: string) => fetchMock.mock.calls.find(([u, i]) => String(u).endsWith(suffix) && i?.method === 'POST');

  it('makes drafts in Problems, and approves one with the edited details', async () => {
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Problems 2'));
    await fireEvent.press(await screen.findByText('Make drafts (1)'));
    await waitFor(() => expect(posted('/batches/batch-1/drafts')).toBeTruthy());
    await fireEvent.changeText(await screen.findByLabelText('LE size'), '2500');
    await fireEvent.press(screen.getByText('Approve new pin'));
    await waitFor(() => expect(posted('/drafts/PHUK-55555555/approve')).toBeTruthy());
    expect(JSON.parse(String(posted('/drafts/PHUK-55555555/approve')![1].body))).toMatchObject({ title: 'Witch Minnie', limitedEditionSize: '2500', characters: 'Minnie Mouse' });
  });

  it('lists the no-match photos without a draft once, with Find pin, Create new pin and Skip photo', async () => {
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Problems 2'));
    expect(await screen.findByText('no-listing.jpg')).toBeTruthy();
    // witch.jpg has a draft above, so it isn't offered again.
    expect(screen.queryByText('witch.jpg')).toBeNull();
    expect(screen.getByText('Find pin')).toBeTruthy();
    expect(screen.getByText('Create new pin')).toBeTruthy();
    expect(screen.getByText('Skip photo')).toBeTruthy();
  });

  it('"Yes, this" uses an existing catalogue pin instead, after the Undo bar', async () => {
    jest.useFakeTimers();
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Problems 2'));
    await fireEvent.press(await screen.findByText('Yes, this'));
    expect(screen.getByText('1 confirmed')).toBeTruthy();
    expect(posted('/drafts/PHUK-55555555/use-existing')).toBeUndefined();
    await passUndo();
    await waitFor(() => expect(posted('/drafts/PHUK-55555555/use-existing')).toBeTruthy());
    expect(JSON.parse(String(posted('/drafts/PHUK-55555555/use-existing')![1].body))).toEqual({ pinhuntId: 'PHUK-10000009' });
  });
});

describe('Matching view', () => {
  const started = new Date(Date.now() - 12_000).toISOString();
  const matchingBatch = {
    ...batch,
    summary: {
      ...batch.summary, total: 3, awaitingMatching: 3, awaitingReview: 0,
      counts: { ...batch.summary.counts, uploaded: 2, matching: 1, suggested: 0 },
    },
    running: { match: true, clean: false },
    items: [
      item('m1', 'x', { status: 'matching', matching_started_at: started, original_filename: 'board-1.jpg' }),
      item('q1', 'x', { status: 'uploaded', original_filename: 'board-2.jpg' }),
      item('q2', 'x', { status: 'uploaded', original_filename: 'board-3.jpg' }),
    ],
  };
  const respond = (b: unknown) => fetchMock.mockImplementation((url: string) => Promise.resolve({
    ok: true, status: 200, json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? b : {}),
  }));

  it('shows the matching on Check when nothing is ready to check yet, with the photo being matched and the queue', async () => {
    respond(matchingBatch);
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText('1 matching now · 2 queued')).toBeTruthy();
    expect(screen.getByText('Matching 3 more in the background · new ones appear here')).toBeTruthy();
    expect(screen.getByText('Nothing to check right now.')).toBeTruthy();
    expect(screen.getByText('board-1.jpg')).toBeTruthy();
    expect(screen.getByText(/^Matching · \d+ s$/)).toBeTruthy();
    expect(screen.getByText('Next')).toBeTruthy();
    expect(screen.getByText('#2 in queue')).toBeTruthy();
    expect(screen.queryByText('Start matching')).toBeNull();
  });

  it('offers to start matching when photos are queued but nothing is running', async () => {
    respond({
      ...matchingBatch, running: { match: false, clean: false },
      items: matchingBatch.items.map((i) => ({ ...i, status: 'uploaded' })),
    });
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Start matching'));
    // Two calls: opening the batch always resumes work (one), then the button (two).
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u, i]) => String(u).endsWith('/batches/batch-1/process') && i?.method === 'POST').length).toBe(2));
  });
});

describe('Stop matching (saves AI calls)', () => {
  const started = new Date(Date.now() - 5_000).toISOString();
  const queued = {
    ...batch,
    summary: { ...batch.summary, total: 3, awaitingMatching: 3, awaitingReview: 0, counts: { ...batch.summary.counts, uploaded: 2, matching: 1, suggested: 0 } },
    running: { match: true, clean: false },
    items: [
      item('m1', 'x', { status: 'matching', matching_started_at: started }),
      item('q1', 'x', { status: 'uploaded' }),
      item('q2', 'x', { status: 'uploaded' }),
    ],
  };
  const stopCalls = () => fetchMock.mock.calls.filter(([u, i]) => String(u).endsWith('/batches/batch-1/stop-matching') && i?.method === 'POST');

  it('asks first, then skips the queued photos and says so', async () => {
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? queued : url.endsWith('/stop-matching') ? { stopped: 2 } : {}),
    }));
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Stop matching'));
    expect(screen.getByText(/Stop matching the 2 queued photos\? No more AI calls are spent on them\. The one matching now finishes\./)).toBeTruthy();
    expect(stopCalls()).toHaveLength(0);
    await fireEvent.press(screen.getByText('Keep matching'));
    expect(stopCalls()).toHaveLength(0);
    await fireEvent.press(screen.getByText('Stop matching'));
    await fireEvent.press(screen.getByText('Stop them'));
    await waitFor(() => expect(stopCalls()).toHaveLength(1));
    expect(await screen.findByText("Stopped: 2 photos won't be matched, so no more AI calls. They're under Problems.")).toBeTruthy();
  });

  it('is not offered when nothing is queued', async () => {
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? { ...queued, items: [queued.items[0]] } : {}),
    }));
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText('1 matching now · 0 queued')).toBeTruthy();
    expect(screen.queryByText('Stop matching')).toBeNull();
  });
});

describe('uploading switches to Matching', () => {
  const upload = jest.requireMock('@/utils/bulkImageUpload');
  const realPick = upload.pickPhotos;
  const realUpload = upload.uploadAll;
  afterEach(() => { upload.pickPhotos = realPick; upload.uploadAll = realUpload; });

  it('opens the Matching tab as uploads start, and refreshes after the first photo lands', async () => {
    let finish!: () => void;
    upload.pickPhotos = async () => [{ key: 'k1', name: 'one.jpg', source: 'file://one.jpg' }, { key: 'k2', name: 'two.jpg', source: 'file://two.jpg' }];
    upload.uploadAll = async (_b: string, _t: string, list: Array<{ key: string }>, onResult: (k: string, o: string) => void) => {
      onResult(list[0].key, 'uploaded');
      await new Promise<void>((r) => { finish = r; });
    };
    await render(<BulkImageBatchScreen />);
    await screen.findByText('Choose photos');
    const loads = () => fetchMock.mock.calls.filter(([u, i]) => String(u).endsWith('/batches/batch-1') && !i?.method || String(u).endsWith('/batches/batch-1') && i?.method === 'GET').length;
    const before = loads();
    // Not awaited: the uploads stay in flight until finish() below.
    const pressed = fireEvent.press(screen.getByText('Choose photos'));
    // Switched straight away, before the uploads finish…
    expect(await screen.findByText(/Nothing waiting to be matched/)).toBeTruthy();
    // …and the batch was reloaded after the first photo, not after five.
    await waitFor(() => expect(loads()).toBeGreaterThan(before));
    finish();
    await pressed;
  });
});

describe('polling', () => {
  it('checks every 4 s while photos await matching (10 s otherwise)', async () => {
    const spy = jest.spyOn(globalThis, 'setInterval');
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? {
        ...batch,
        summary: { ...batch.summary, awaitingMatching: 1, counts: { ...batch.summary.counts, uploaded: 1 } },
        items: [...batch.items, item('q', 'x', { status: 'uploaded' })],
      } : url.includes('/items/') ? detail('a', 'Castle Mickey') : {}),
    }));
    await render(<BulkImageBatchScreen />);
    await screen.findByText(/^Matching 1/);
    await waitFor(() => expect(spy.mock.calls.some((c) => c[1] === 4_000)).toBe(true));
    expect(spy.mock.calls.some((c) => c[1] === 10_000)).toBe(false);
    spy.mockRestore();
  });
});

describe('matchingView', () => {
  const { matchingView, roughDuration } = jest.requireActual('../app/admin/bulk-images/[batchId]');
  it('counts seconds so far and a rough time left across the running slots', () => {
    const now = Date.parse('2026-12-09T12:00:30Z');
    const v = matchingView([
      { id: 'a', status: 'matching', matching_started_at: '2026-12-09T12:00:00Z' },
      { id: 'b', status: 'matching', matching_started_at: '2026-12-09T12:00:20Z' },
      { id: 'c', status: 'uploaded' }, { id: 'd', status: 'uploaded' }, { id: 'e', status: 'suggested' },
    ], now);
    expect(v.now.map((x: { seconds: number }) => x.seconds)).toEqual([30, 10]);
    expect(v.queued).toHaveLength(2);
    expect(v.etaSeconds).toBe(2 * 22);
    expect(roughDuration(44)).toBe('under a minute');
    expect(roughDuration(600)).toBe('about 10 min');
  });
});

describe('All photos', () => {
  const mixed = {
    ...batch,
    summary: {
      ...batch.summary, total: 5, awaitingReview: 1, published: 1,
      counts: { ...batch.summary.counts, suggested: 1, cleaning: 1, published: 1, failed: 1, uploaded: 1 },
    },
    items: [
      item('r1', 'Castle Mickey', { original_filename: 'review-me.jpg' }),
      item('c1', 'x', { status: 'cleaning', matched_pinhunt_id: 'PHUK-c1', matchedTitle: 'Stitch Pin', original_filename: 'cleaning.jpg' }),
      item('p1', 'x', { status: 'published', matched_pinhunt_id: 'PHUK-p1', matchedTitle: 'Witch Minnie', original_filename: 'done.jpg' }),
      item('f1', 'x', { status: 'failed', failed_stage: 'clean', error: 'Pixian timed out', original_filename: 'broken.jpg' }),
      item('u1', 'x', { status: 'uploaded', original_filename: 'queued.jpg' }),
    ],
  };
  beforeEach(() => {
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(url.endsWith('/batches/batch-1') ? mixed : url.includes('/items/') ? detail('r1', 'Castle Mickey') : {}),
    }));
  });

  it('the Published chip lists the batch\'s published photos', async () => {
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('All 5'));
    await fireEvent.press(await screen.findByText('Published 1'));
    expect(await screen.findByText('done.jpg')).toBeTruthy();
    expect(screen.getByText('Witch Minnie')).toBeTruthy();
    expect(screen.queryByText('broken.jpg')).toBeNull();
  });

  it('shows every photo with its status, and finds one by filename', async () => {
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('All 5'));
    expect(await screen.findByText('Failed at clean-up')).toBeTruthy();
    expect(screen.getByText('Pixian timed out')).toBeTruthy();
    expect(screen.getByText('Queued')).toBeTruthy();
    expect(screen.getByText('Matched · to check')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Find a photo'), 'stitch');
    expect(screen.getByText('cleaning.jpg')).toBeTruthy();
    expect(screen.queryByText('done.jpg')).toBeNull();
  });

  it('shows confirmed photos being cleaned (from the header), not just a count', async () => {
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText(/^Cleaning \d/));
    expect(await screen.findByText('Being cleaned (1)')).toBeTruthy();
    expect(screen.getByText('Stitch Pin')).toBeTruthy();
  });
});

describe('filterAll', () => {
  const { filterAll } = jest.requireActual('../app/admin/bulk-images/[batchId]');
  it('groups statuses into stages and searches filename and pin', () => {
    const rows = [
      { status: 'flagged', original_filename: 'a.jpg', matchedTitle: null, matched_pinhunt_id: null, topCandidate: { pinhuntId: 'PHUK-1', title: 'Dumbo' } },
      { status: 'skipped', original_filename: 'b.jpg', matchedTitle: null, matched_pinhunt_id: null, topCandidate: null },
      { status: 'confirmed', original_filename: 'c.jpg', matchedTitle: 'Dumbo LE', matched_pinhunt_id: 'PHUK-2', topCandidate: null },
    ];
    expect(filterAll(rows, 'review', '')).toHaveLength(1);
    expect(filterAll(rows, 'problems', '')).toHaveLength(1);
    expect(filterAll(rows, 'cleaning', '')).toHaveLength(1);
    expect(filterAll(rows, 'everything', 'dumbo')).toHaveLength(2);
  });
});

describe('Edit crop from Review, then match again from the new crop', () => {
  beforeEach(() => { jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800)); });
  const serve = () => fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
    const body = url.endsWith('/batches/batch-1') ? batch
      : url.endsWith('/items/a/crop') ? { status: 'suggested', canRematch: true }
      : url.endsWith('/items/a/rematch') ? { status: 'uploaded' }
      : url.endsWith('/items/a') ? { ...detail('a', 'Castle Mickey'), crop: { sourceUrl: 'https://signed/a-original.jpg', box: [0.1, 0.1, 0.9, 0.9], saved: false } }
      : url.endsWith('/items/b') ? detail('b', 'Minnie Macaron')
      : {};
    void init;
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  const called = (end: string) => fetchMock.mock.calls.some(([u]) => String(u).endsWith(end));

  it('saves the crop of an undecided photo and offers to match it from the new crop, which sends it back to matching', async () => {
    serve();
    await openScreen();
    await fireEvent.press(await screen.findByText('Edit crop'));
    await fireEvent.press(await screen.findByText('Whole photo'));
    await fireEvent.press(screen.getByText('Crop & clean'));
    expect(await screen.findByText('Crop saved')).toBeTruthy();
    expect(called('/items/a/rematch')).toBe(false);
    await fireEvent.press(screen.getByText('Match from new crop'));
    await waitFor(() => expect(called('/items/a/rematch')).toBe(true));
    // It leaves Review: the next photo is shown.
    expect(await screen.findByText('Minnie Macaron')).toBeTruthy();
  });

  it('"Use the same match" closes without matching again', async () => {
    serve();
    await openScreen();
    await fireEvent.press(await screen.findByText('Edit crop'));
    await fireEvent.press(await screen.findByText('Whole photo'));
    await fireEvent.press(screen.getByText('Crop & clean'));
    await fireEvent.press(await screen.findByText('Use the same match'));
    await waitFor(() => expect(screen.queryByText('Crop saved')).toBeNull());
    expect(called('/items/a/rematch')).toBe(false);
  });
});
