/**
 * Read a local file (a `file://` URI from the image picker or manipulator) as
 * bytes, for Supabase Storage uploads on iOS/Android.
 *
 * Why not FormData: since Expo SDK 57 the global `fetch` is `expo/fetch`,
 * which rejects React Native's `{ uri, name, type }` FormData file parts
 * ("Unsupported FormDataPart implementation", issue #1185). Uploading the
 * bytes works with every fetch, the same way submissionImage.ts uploads.
 */
import * as FileSystem from 'expo-file-system/legacy';

export async function readLocalFileBytes(uri: string): Promise<Uint8Array> {
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
