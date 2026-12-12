// Native photo uploads send the file's bytes (expo/fetch rejects RN FormData file parts, #1187).
import { readLocalFileBytes } from '../utils/localFileBytes';

const mockRead = jest.fn((..._args: unknown[]) => Promise.resolve(''));
jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: (...args: unknown[]) => mockRead(...args),
  EncodingType: { Base64: 'base64' },
}));

it('reads the file as base64 and returns its exact bytes, binary included', async () => {
  const original = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  mockRead.mockResolvedValueOnce(btoa(String.fromCharCode(...original)));
  const bytes = await readLocalFileBytes('file:///photo.jpg');
  expect(mockRead).toHaveBeenCalledWith('file:///photo.jpg', { encoding: 'base64' });
  expect(bytes).toBeInstanceOf(Uint8Array);
  expect(Array.from(bytes)).toEqual(Array.from(original));
});

it('fails if the file cannot be read', async () => {
  mockRead.mockRejectedValueOnce(new Error('File not found'));
  await expect(readLocalFileBytes('file:///gone.jpg')).rejects.toThrow('File not found');
});
