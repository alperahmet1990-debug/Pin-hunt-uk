// react-native-keyboard-controller is a native module; use its own Jest mock
// everywhere (components/ui/Sheet imports it, and most screens import Sheet).
// KeyboardAvoidingView carries a testID so tests can check a text field sits
// inside the shared keyboard handling (B-P1-21, #47).
jest.mock('react-native-keyboard-controller', () => {
  const mock = require('react-native-keyboard-controller/jest');
  const { createElement } = require('react');
  const { View } = require('react-native');
  return {
    ...mock,
    KeyboardAvoidingView: props => createElement(View, { testID: 'keyboard-avoiding-view', ...props }),
  };
});
// useColors reads the saved Appearance choice (#224) from AsyncStorage, and
// nearly every component calls useColors: use the package's in-memory mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// expo-camera is a native module (the Find tab's live camera, #117). Tests get
// a stand-in CameraView that reports ready and returns a fixed photo, and a
// permission hook a test can steer through global.__cameraPermission.
jest.mock('expo-camera', () => {
  const React = require('react');
  const { View } = require('react-native');
  const CameraView = React.forwardRef((props, ref) => {
    React.useImperativeHandle(ref, () => ({
      takePictureAsync: () => Promise.resolve({ uri: 'file:///camera.jpg', width: 3024, height: 4032 }),
    }));
    React.useEffect(() => { props.onCameraReady?.(); }, []);
    return React.createElement(View, { testID: props.testID, accessibilityLabel: 'Camera preview' });
  });
  return {
    CameraView,
    useCameraPermissions: () => [
      globalThis.__cameraPermission === undefined ? { granted: true, canAskAgain: true } : globalThis.__cameraPermission,
      jest.fn(),
    ],
  };
});
// expo-notifications is a native module (#35). Tests get a stand-in that a
// test can steer through global.__push: permission answers, the device
// token, and the tap that launched the app.
jest.mock('expo-notifications', () => {
  const state = () => {
    global.__push = global.__push || {};
    return global.__push;
  };
  const listeners = new Set();
  return {
    AndroidImportance: { HIGH: 4 },
    setNotificationHandler: jest.fn(),
    setNotificationChannelAsync: jest.fn(() => Promise.resolve(null)),
    getPermissionsAsync: jest.fn(() => Promise.resolve(state().permission || { granted: false, canAskAgain: true, status: 'undetermined' })),
    requestPermissionsAsync: jest.fn(() => Promise.resolve(state().answer || { granted: false, canAskAgain: false, status: 'denied' })),
    getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ type: 'expo', data: state().token || 'ExponentPushToken[testtesttesttesttestte]' })),
    unregisterForNotificationsAsync: jest.fn(() => Promise.resolve()),
    getLastNotificationResponse: jest.fn(() => state().launch || null),
    clearLastNotificationResponse: jest.fn(() => { state().launch = null; }),
    addNotificationResponseReceivedListener: jest.fn((fn) => {
      listeners.add(fn);
      return { remove: () => listeners.delete(fn) };
    }),
    // Test helper: simulate a tap on a notification carrying `data`.
    __tap: (data) => listeners.forEach((fn) => fn({ notification: { request: { content: { data } } } })),
  };
});
// The AI photo consent asks the server which AI services are live (#1174).
// Tests answer with the full list without a network call, so screens' own
// fetch mocks see only their requests. utils/__tests__/aiPhotoProviders.test.ts
// tests the real loader.
jest.mock('./utils/aiPhotoProviders', () => {
  const actual = jest.requireActual('./utils/aiPhotoProviders');
  const { AI_PHOTO_PROVIDER_IDS } = jest.requireActual('./utils/aiPhotoConsent');
  return { ...actual, loadAiPhotoProviders: jest.fn(() => Promise.resolve([...AI_PHOTO_PROVIDER_IDS])) };
});
