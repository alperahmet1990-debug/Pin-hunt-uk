import React from 'react';
import { Alert, Platform } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import EditProfileScreen from '../app/edit-profile';

// Avatar upload (#1185 follow-up): native sends the file's bytes because expo/fetch
// rejects React Native { uri } FormData parts; web keeps its FormData body.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { user: { id: 'u1' }, access_token: 't' } }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: jest.fn() }), useLocalSearchParams: () => ({}) }));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///pick/me.png' }] })),
}));
const mockReadAsString = jest.fn((_uri: string, _opts: unknown) => Promise.resolve('SlBFRyE=')); // "JPEG!"
jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: (uri: string, opts: unknown) => mockReadAsString(uri, opts),
  EncodingType: { Base64: 'base64' },
}));
const mockUpload = jest.fn((_path: string, _body: unknown, _opts: unknown) => Promise.resolve({ error: null }));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    storage: {
      from: () => ({
        upload: (path: string, body: unknown, opts: unknown) => mockUpload(path, body, opts),
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.example/${path}` } }),
      }),
    },
  },
}));
const mockUpdate = jest.fn((_p: unknown) => Promise.resolve({}));
jest.mock('@/context/ProfileContext', () => ({
  useProfile: () => ({
    profile: { username: 'alper1990', profileVisibility: 'public' },
    updateMyProfile: (p: unknown) => mockUpdate(p),
    checkUsernameAvailable: jest.fn(() => Promise.resolve(true)),
    refreshProfile: jest.fn(() => Promise.resolve()),
  }),
}));

async function pickFromLibrary() {
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<EditProfileScreen />);
  await fireEvent.press(screen.getByLabelText('Change profile photo'));
  const buttons = alertSpy.mock.calls[0][2] as Array<{ text: string; onPress?: () => Promise<void> }>;
  await act(async () => { await buttons.find((b) => b.text === 'Choose from Library')!.onPress!(); });
  alertSpy.mockRestore();
}

describe('Edit Profile: avatar upload body', () => {
  const realOS = Platform.OS;
  beforeEach(() => { mockUpload.mockClear(); mockReadAsString.mockClear(); mockUpdate.mockClear(); });
  afterEach(() => { Object.defineProperty(Platform, 'OS', { value: realOS, configurable: true }); });

  it('native: uploads the file bytes with the content type, no FormData', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    const appendSpy = jest.spyOn(FormData.prototype, 'append');
    await pickFromLibrary();
    expect(mockReadAsString).toHaveBeenCalledWith('file:///pick/me.png', { encoding: 'base64' });
    expect(mockUpload).toHaveBeenCalledTimes(1);
    const [path, body, opts] = mockUpload.mock.calls[0];
    expect(path).toBe('u1/avatar.png');
    expect(body).toBeInstanceOf(Uint8Array);
    expect(String.fromCharCode(...(body as Uint8Array))).toBe('JPEG!');
    expect(opts).toEqual({ upsert: true, contentType: 'image/png' });
    expect(appendSpy).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith({ avatarUrl: expect.stringContaining('https://cdn.example/u1/avatar.png?t=') });
    appendSpy.mockRestore();
  });

  it('web: keeps the FormData body and options it always sent', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    await pickFromLibrary();
    expect(mockReadAsString).not.toHaveBeenCalled();
    const [path, body, opts] = mockUpload.mock.calls[0];
    expect(path).toBe('u1/avatar.png');
    expect(body).toBeInstanceOf(FormData);
    expect(opts).toEqual({ upsert: true });
  });
});
