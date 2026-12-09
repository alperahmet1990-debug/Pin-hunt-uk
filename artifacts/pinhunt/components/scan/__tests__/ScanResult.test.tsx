import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ScanResult, type ScanCandidate } from '../ScanResult';

let mockEntries: Record<string, { status: string; quantity: number }> = {};
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ getEntry: (id: string) => mockEntries[id] }),
}));

// UX-005 (#112): single-answer scan result.
const pin = (id: string, title: string, imageUrl?: string) =>
  ({ id, title, collection: 'Park Icons', imageUrl } as unknown as ScanCandidate['pin']);
const three: ScanCandidate[] = [
  { pin: pin('p1', 'Castle Fireworks', 'https://example.test/p1.jpg'), confidence: 88, reasoning: 'Castle outline and fireworks' },
  { pin: pin('p2', 'Dumbo Blue Sky'), confidence: 62, reasoning: 'Blue sky' },
  { pin: pin('p3', 'Mickey Classic'), confidence: 41, reasoning: 'Ears' },
];
const insights = { textOnPin: 'DLP 2024', characters: ['Dumbo'], logos: [], keywords: ['castle'], webGuesses: [] };

function setup(over: Partial<React.ComponentProps<typeof ScanResult>> = {}) {
  const props = {
    photoUri: 'file:///photo.jpg',
    candidates: three,
    insights,
    showDetails: false,
    onConfirm: jest.fn(),
    onOpenPin: jest.fn(),
    onNoneOfThese: jest.fn(),
    ...over,
  };
  return { props, view: render(<ScanResult {...props} />) };
}

describe('ScanResult', () => {
  it('shows the photo beside the best match, with no scan internals for collectors', async () => {
    await setup().view;
    expect(screen.getByRole('header', { name: 'Is this your pin?' })).toBeTruthy();
    expect(screen.getByLabelText('Your photo')).toBeTruthy();
    expect(screen.getByText('Castle Fireworks')).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.queryByText(/Castle outline/)).toBeNull();
    expect(screen.queryByText(/What the scan saw/)).toBeNull();
    expect(screen.queryByText(/Scan details/)).toBeNull();
  });

  it('"That\'s it" confirms the pin shown', async () => {
    const { props, view } = setup();
    await view;
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(props.onConfirm).toHaveBeenCalledWith(three[0].pin);
  });

  it('"Not it" removes that pin and "That\'s it" until another is picked (#299); "None of these" opens recovery', async () => {
    const { props, view } = setup();
    await view;
    expect(screen.queryByText('Dumbo Blue Sky')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    expect(screen.getByRole('header', { name: 'Is it one of these?' })).toBeTruthy();
    // The rejected pin is gone and nothing can be confirmed yet.
    expect(screen.getByTestId('scan-match-empty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: "That's it" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not it' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Castle Fireworks/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Compare Dumbo Blue Sky' }));
    // Dumbo is now beside the photo; the rejected Castle doesn't come back.
    expect(screen.getByRole('button', { name: 'Dumbo Blue Sky. Open pin details' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Compare Castle Fireworks' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(props.onConfirm).toHaveBeenCalledWith(three[1].pin);
    await fireEvent.press(screen.getByRole('button', { name: 'None of these' }));
    expect(props.onNoneOfThese).toHaveBeenCalled();
  });

  it('"None of these" is a real button with its subtitle, not a text link (#938)', async () => {
    const { props, view } = setup();
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    const none = screen.getByRole('button', { name: 'None of these' });
    expect(none.props.accessibilityHint).toBe('Search by name, retake the photo or add the pin');
    expect(screen.getByText('Search by name or add the pin')).toBeTruthy();
    await fireEvent.press(none);
    expect(props.onNoneOfThese).toHaveBeenCalledTimes(1);
  });

  it('says which picture is which (#298)', async () => {
    await setup().view;
    expect(screen.getByText('Your photo')).toBeTruthy();
    expect(screen.getByText('Our match')).toBeTruthy();
    expect(screen.queryByText('Catalogue')).toBeNull();
  });

  it('one candidate: "Not it" opens the options straight away', async () => {
    const { props, view } = setup({ candidates: [three[0]] });
    await view;
    expect(screen.getByRole('header', { name: 'Is this your pin?' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    expect(screen.queryByText(/Or is it/)).toBeNull();
    expect(props.onNoneOfThese).toHaveBeenCalledTimes(1);
  });

  it('several candidates: "Not it" shows the others, not the options', async () => {
    const { props, view } = setup();
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    expect(props.onNoneOfThese).not.toHaveBeenCalled();
  });

  it('all low confidence: asks, with the alternatives already showing', async () => {
    await setup({ candidates: three.map(c => ({ ...c, confidence: 30 })) }).view;
    expect(screen.getByRole('header', { name: 'Not sure. Is it one of these?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Compare Dumbo Blue Sky' })).toBeTruthy();
  });

  it('tapping the match opens the pin, even one with no catalogue photo', async () => {
    const { props, view } = setup({ candidates: [three[1]] });
    await view;
    await fireEvent.press(screen.getByRole('button', { name: 'Dumbo Blue Sky. Open pin details' }));
    expect(props.onOpenPin).toHaveBeenCalledWith(three[1].pin);
  });

  it('"View pin details" opens the pin shown, without adding it', async () => {
    const { props, view } = setup();
    await view;
    await fireEvent.press(screen.getByTestId('scan-view-details'));
    expect(props.onOpenPin).toHaveBeenCalledWith(three[0].pin);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it('admins can expand scan details: confidence, reasoning and what the scan saw', async () => {
    await setup({ showDetails: true }).view;
    expect(screen.queryByText(/88%/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /Scan details/ }));
    expect(screen.getByText(/Castle Fireworks · 88%/)).toBeTruthy();
    expect(screen.getByText('Castle outline and fireworks')).toBeTruthy();
    expect(screen.getByText('What the scan saw')).toBeTruthy();
    expect(screen.getByText('“DLP 2024”')).toBeTruthy();
  });

  it('admins see how long the scan took, stage by stage', async () => {
    const { view } = setup({
      showDetails: true,
      timing: { prepareMs: 400, requestMs: 12000, server: { auth: 200, describe: 2500, rank: 4000, verify: 4500, total: 11000 }, cached: false },
    });
    await view;
    await fireEvent.press(screen.getByText('Scan details (admin)'));
    expect(screen.getByText('How long it took: 12.4 s')).toBeTruthy();
    expect(screen.getByText('Describe photo (AI)')).toBeTruthy();
    expect(screen.getByText('4.5 s')).toBeTruthy();
    expect(screen.getByText('Upload, network, pin lookup')).toBeTruthy();
  });

  it('offers "Add your photo" only when the shown match has no catalogue photo', async () => {
    const onAddPhoto = jest.fn();
    await setup({ onAddPhoto }).view;
    // Best match p1 has a photo.
    expect(screen.queryByTestId('scan-add-photo')).toBeNull();
    // Compare p2 (no photo) instead.
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Compare Dumbo Blue Sky' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add your photo' }));
    expect(onAddPhoto).toHaveBeenCalledWith(expect.objectContaining({ id: 'p2' }));
  });

  it('shows no "Add your photo" when the screen does not handle it', async () => {
    await setup({ candidates: [three[1]] }).view;
    expect(screen.queryByTestId('scan-add-photo')).toBeNull();
  });

  describe('collection status (UXR-05)', () => {
    beforeEach(() => { mockEntries = {}; });
    it('shows Owned, with the quantity when more than 1', async () => {
      mockEntries = { p1: { status: 'owned', quantity: 3 } };
      await setup().view;
      expect(screen.getByText('Owned')).toBeTruthy();
      expect(screen.getByText('You own 3')).toBeTruthy();
    });
    it('shows plain Owned for a single copy', async () => {
      mockEntries = { p1: { status: 'owned', quantity: 1 } };
      await setup().view;
      expect(screen.getByText('Owned')).toBeTruthy();
      expect(screen.queryByText(/You own/)).toBeNull();
    });
    it('shows ISO for a wanted pin, not For Trade', async () => {
      mockEntries = { p1: { status: 'wanted', quantity: 1 } };
      await setup().view;
      expect(screen.getByText('ISO')).toBeTruthy();
      expect(screen.queryByText('For Trade')).toBeNull();
      expect(screen.queryByText('Owned')).toBeNull();
    });
    it('shows For Trade for a for_trade pin, not ISO', async () => {
      mockEntries = { p1: { status: 'for_trade', quantity: 1 } };
      await setup().view;
      expect(screen.getByText('For Trade')).toBeTruthy();
      expect(screen.queryByText('ISO')).toBeNull();
    });
    it('shows nothing extra for a pin with no status', async () => {
      mockEntries = { p1: { status: 'none', quantity: 1 } };
      await setup().view;
      expect(screen.queryByTestId('scan-match-status')).toBeNull();
    });
  });
});
