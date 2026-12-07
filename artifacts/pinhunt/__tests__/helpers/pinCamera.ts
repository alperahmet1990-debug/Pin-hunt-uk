/**
 * Drive PinHunt's full-screen pin camera (components/scan/FullScreenCamera,
 * #392, #989) in screen tests. expo-camera is the stand-in from
 * jest.setup.js; mock expo-image-manipulator in the test file.
 */
import { act, fireEvent, screen, within } from '@testing-library/react-native';

type Node = { props: Record<string, unknown>; parent: Node | null };

/** The camera modal's onDismiss (iOS calls it once the modal has gone). */
function dismissOf(camera: Node): () => void {
  let node: Node | null = camera;
  while (node && typeof node.props.onDismiss !== 'function') node = node.parent;
  if (!node) throw new Error('No camera modal');
  return node.props.onDismiss as () => void;
}

/** Gives the preview a size, so the frame and its coach line show. */
export async function layoutPinCamera() {
  const camera = await screen.findByTestId('full-screen-camera');
  await act(async () => {
    fireEvent(within(camera).getByTestId('scan-camera-root'), 'layout', {
      nativeEvent: { layout: { width: 360, height: 360 } },
    });
  });
  return camera;
}

/** Presses the shutter. */
export async function shootPinCamera() {
  const camera = await layoutPinCamera();
  await fireEvent.press(within(camera).getByRole('button', { name: 'Take photo' }));
}

/**
 * Presses a button inside the camera that closes it, then reports the
 * modal's dismissal, as iOS does once its animation ends.
 */
async function pressAndDismiss(name: string) {
  const camera = await screen.findByTestId('full-screen-camera');
  const onDismiss = dismissOf(camera as unknown as Node);
  await fireEvent.press(within(camera).getByRole('button', { name }));
  await act(async () => { onDismiss(); });
}

/** The camera's library button: the picker opens once the camera has gone. */
export const chooseLibraryInPinCamera = () => pressAndDismiss('Choose a photo from your library');

/** "Choose Photo" on the camera-refused card. */
export const choosePhotoWithoutCamera = () => pressAndDismiss('Choose Photo');

export const closePinCamera = () => pressAndDismiss('Close camera');
