import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { PinImage } from '../PinImage';
import { PLACEHOLDER_IMAGE } from '@/utils/pinImage';

// B-P1-14a (#39): catalogue pin images are cached on the device.
let mockProps: Record<string, unknown> = {};
jest.mock('expo-image', () => ({
  Image: (props: Record<string, unknown>) => { mockProps = props; return null; },
}));
describe('PinImage', () => {
  it('caches to memory and disk, keyed by the image URL', async () => {
    await render(<PinImage source={{ uri: 'https://example.test/p1.jpg' }} style={{ width: 44, height: 44 }} />);
    expect(mockProps.cachePolicy).toBe('memory-disk');
    expect(mockProps.recyclingKey).toBe('https://example.test/p1.jpg');
    expect(mockProps.contentFit).toBe('cover');
  });

  it('takes an explicit recycling key and content fit', async () => {
    await render(<PinImage source={{ uri: 'https://example.test/p1.jpg' }} recyclingKey="PHUK-00000001" contentFit="contain" />);
    expect(mockProps.recyclingKey).toBe('PHUK-00000001');
    expect(mockProps.contentFit).toBe('contain');
  });

  // UX-066 (#308): no photo → the drawn placeholder, read as "No photo yet".
  it('draws the no-photo placeholder instead of an image', async () => {
    mockProps = {};
    await render(<PinImage source={PLACEHOLDER_IMAGE} style={{ width: 44, height: 44 }} />);
    expect(mockProps).toEqual({});
    expect(screen.getByTestId('no-photo-placeholder')).toBeTruthy();
    expect(screen.getByLabelText('No photo yet')).toBeTruthy();
  });

  it('names the pin with the placeholder, or stays silent inside a labelled tile', async () => {
    await render(<PinImage source={PLACEHOLDER_IMAGE} accessibilityLabel="Dumbo Blue Sky" />);
    expect(screen.getByLabelText('Dumbo Blue Sky. No photo yet')).toBeTruthy();
    await render(<PinImage source={PLACEHOLDER_IMAGE} accessible={false} />);
    expect(screen.queryByLabelText('No photo yet')).toBeNull();
  });

  // #40: small on screen → the 256/512 px copy, with the full photo as fallback.
  describe('small copies', () => {
    const FULL = 'https://project.example/storage/v1/object/public/pin-catalogue/uuid-1/bulk-a.jpg?v=3';
    const SMALL = 'https://project.example/storage/v1/object/public/pin-catalogue/thumbs/256/uuid-1/bulk-a.jpg?v=3';
    const uriShown = () => (mockProps.source as { uri: string }).uri;

    it('loads the small copy for a small image, still keyed by the photo', async () => {
      await render(<PinImage source={{ uri: FULL }} style={[{ width: 48 }, { height: 48 }]} />);
      expect(uriShown()).toBe(SMALL);
      expect(mockProps.recyclingKey).toBe(FULL);
    });

    it('loads the 512 copy for a mid-size tile, and the photo when large or unsized', async () => {
      await render(<PinImage source={{ uri: FULL }} style={{ width: 160, height: 160 }} />);
      expect(uriShown()).toContain('/thumbs/512/');
      await render(<PinImage source={{ uri: FULL }} style={{ width: 320, height: 320 }} />);
      expect(uriShown()).toBe(FULL);
      await render(<PinImage source={{ uri: FULL }} style={{ width: '100%', aspectRatio: 1 }} />);
      expect(uriShown()).toBe(FULL);
    });

    it('falls back to the full photo when the copy is missing, without reporting an error', async () => {
      const onError = jest.fn();
      await render(<PinImage source={{ uri: FULL }} style={{ width: 48, height: 48 }} onError={onError} />);
      expect(uriShown()).toBe(SMALL);
      await act(async () => { (mockProps.onError as (e: unknown) => void)({ error: '404' }); });
      expect(uriShown()).toBe(FULL);
      expect(onError).not.toHaveBeenCalled();
      // The full photo failing too is a real error.
      await act(async () => { (mockProps.onError as (e: unknown) => void)({ error: '404' }); });
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('leaves other hosts alone', async () => {
      await render(<PinImage source={{ uri: 'https://example.test/p1.jpg' }} style={{ width: 44, height: 44 }} />);
      expect(uriShown()).toBe('https://example.test/p1.jpg');
    });
  });
});
