/**
 * usePinCamera — PinHunt's full-screen pin camera (#392) for any screen that
 * photographs one pin (#989): Add a pin (front and back), Contribute a photo,
 * Edit submission, the admin pin editor and Image backfill. Scan a pin has
 * its own live camera in the Find tab.
 *
 * Render `cameraElement` once in the screen (inside a modal sheet if the
 * buttons live there), then call `takePhoto(coach)` or `pickImage(source,
 * coach)`. The photo comes back cropped to the frame, so there's no separate
 * crop screen.
 *
 * iOS/Android only. On web `cameraElement` is null and `pickImage('camera')`
 * opens the photo picker, as before.
 */
import React, { useCallback, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { FullScreenCamera } from '@/components/scan/FullScreenCamera';
import type { ScanCameraPhoto } from '@/components/scan/ScanCamera';
import { compressSubmissionImage, pickSubmissionImage, type PickedImage } from '@/utils/submissionImage';

export const FRONT_COACH = 'Front of the pin, fill the frame';
export const BACK_COACH = 'Back of the pin, fill the frame';

/** A cropped photo, a switch to the photo library, or null when closed. */
export type PinCameraResult = { photo: ScanCameraPhoto } | { library: true } | null;

export function usePinCamera() {
  /** The live pin camera is native-only; web keeps the photo picker. */
  const live = Platform.OS !== 'web';
  const [visible, setVisible] = useState(false);
  const [coach, setCoach] = useState<string | undefined>(undefined);
  const settle = useRef<((result: PinCameraResult) => void) | null>(null);

  const finish = (result: PinCameraResult) => {
    const resolve = settle.current;
    settle.current = null;
    resolve?.(result);
  };

  /** Opens the camera; resolves once a photo is taken, the library is chosen, or it's closed. */
  const takePhoto = useCallback((coachLine?: string) => new Promise<PinCameraResult>(resolve => {
    settle.current?.(null);
    settle.current = resolve;
    setCoach(coachLine);
    setVisible(true);
  }), []);

  /**
   * Like pickSubmissionImage, but 'camera' opens the pin camera on a phone.
   * Returns the compressed image, or null if cancelled or denied.
   */
  const pickImage = useCallback(async (source: 'camera' | 'library', coachLine?: string): Promise<PickedImage | null> => {
    if (source === 'library' || !live) return pickSubmissionImage(source);
    const result = await takePhoto(coachLine);
    if (!result) return null;
    if ('library' in result) return pickSubmissionImage('library');
    try {
      return await compressSubmissionImage(result.photo.uri, result.photo.width, result.photo.height);
    } catch {
      Alert.alert('Could not read the photo', 'Please try again, or choose a photo.');
      return null;
    }
  }, [live, takePhoto]);

  const cameraElement = live ? (
    <FullScreenCamera
      visible={visible}
      onClose={reason => {
        setVisible(false);
        // For the library, wait: onLibrary follows once the camera has gone.
        if (reason !== 'library') finish(null);
      }}
      onCapture={photo => { setVisible(false); finish({ photo }); }}
      onError={() => Alert.alert('Could not take the photo', 'Please try again, or choose a photo.')}
      onLibrary={() => finish({ library: true })}
      coach={coach}
    />
  ) : null;

  return { live, takePhoto, pickImage, cameraElement };
}
