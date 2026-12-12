// Posting a wall photo says which step failed and the server's own reason.
import { wallPostErrorLine } from '../utils/userError';
import { SCAN_SERVER_UNREACHABLE_MESSAGE } from '../utils/identifyPin';

const err = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra);

describe('wallPostErrorLine', () => {
  it('shows collector-facing limits and refusals as they are', () => {
    expect(wallPostErrorLine('save', err("You've posted a lot today. Try again tomorrow.", { code: 'P0001' })))
      .toBe("You've posted a lot today. Try again tomorrow.");
    expect(wallPostErrorLine('save', err('Your wall is full (500 photos). Remove some to add more.')))
      .toBe('Your wall is full (500 photos). Remove some to add more.');
    expect(wallPostErrorLine('save', err('This account cannot post photos.', { code: '42501' })))
      .toBe('This account cannot post photos.');
  });

  it('names the upload problem and appends the server text', () => {
    expect(wallPostErrorLine('upload', err('Bucket not found'))).toBe(
      "Couldn't upload the photo: photo storage isn't set up on the server. Details: Bucket not found");
    expect(wallPostErrorLine('upload', err('The object exceeded the maximum allowed size', { status: 413 }))).toMatch(
      /^Couldn't upload the photo: it's too large \(5 MB at most\)\. Details: /);
    expect(wallPostErrorLine('upload', err('mime type image/gif is not supported'))).toMatch(/file type isn't allowed/);
    expect(wallPostErrorLine('upload', err('new row violates row-level security policy', { status: 403 }))).toMatch(
      /^Couldn't upload the photo: the server refused it\. Details: new row violates/);
    expect(wallPostErrorLine('upload', err('Something odd'))).toBe("Couldn't upload the photo. Details: Something odd");
  });

  it('names the save problem and appends the server text', () => {
    expect(wallPostErrorLine('save', err("Could not find the table 'public.wall_photos' in the schema cache", { code: 'PGRST205' })))
      .toMatch(/^Couldn't save the photo to your wall: walls aren't set up on the server\. Details: /);
    expect(wallPostErrorLine('save', err('new row for relation "wall_photos" violates check constraint', { code: '23514' })))
      .toMatch(/rejected the file name\. Details: /);
    expect(wallPostErrorLine('save', err(''))).toBe("Couldn't save the photo to your wall.");
  });

  it('says offline or signed out in plain words, still with details', () => {
    expect(wallPostErrorLine('upload', new TypeError('Network request failed'))).toBe(
      "You're offline. Check your connection and try again. Details: Network request failed");
    expect(wallPostErrorLine('save', err('JWT expired', { code: 'PGRST301' }))).toMatch(/^Please sign in again\./);
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(wallPostErrorLine('upload', abort)).toBe(
      "That took too long. PinHunt didn't hear back in time. Please try again. Details: The operation was aborted");
    expect(wallPostErrorLine('save', err('Gateway Timeout', { status: 504 }))).toMatch(/^That took too long\./);
    expect(wallPostErrorLine('upload', err(SCAN_SERVER_UNREACHABLE_MESSAGE))).toMatch(
      /^PinHunt can't reach its server right now\. It's not your connection\./);
  });

  it('shortens very long server text', () => {
    const line = wallPostErrorLine('save', err('the server said no '.repeat(30)));
    expect(line.length).toBeLessThan(220);
    expect(line).toMatch(/\.\.\.$/);
  });
});

describe('redactDetails', () => {
  it('removes tokens and email addresses from the details shown', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcDEF_123-xyz';
    const line = wallPostErrorLine('save', err(`denied for ${jwt} (pat@example.com) key ${'a'.repeat(48)}`));
    expect(line).toBe("Couldn't save the photo to your wall. Details: denied for [token] ([email]) key [token]");
  });

  it('redacts a Bearer token too', () => {
    expect(wallPostErrorLine('upload', err(`bad header Bearer ${'Ab9_'.repeat(12)}`))).toBe(
      "Couldn't upload the photo. Details: bad header [token]");
  });

  it('redacts long base64, signed-URL and key-like strings', () => {
    const b64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo+/abcdefghij0123456789==';
    const signed = 'token=' + 'a1.B2_c3-'.repeat(6);
    expect(wallPostErrorLine('upload', err(`bad ${b64} at ${signed}`))).toBe(
      "Couldn't upload the photo. Details: bad [token] at [token]");
  });

  it('keeps short identifiers and ordinary words', () => {
    expect(wallPostErrorLine('save', err('duplicate key value violates unique constraint "wall_photos_image_path_key"', { code: '23505' })))
      .toMatch(/Details: duplicate key value violates unique constraint "wall_photos_image_path_key"$/);
  });

  it('leaves ordinary server text alone', () => {
    expect(wallPostErrorLine('upload', err('Bucket not found'))).toMatch(/Details: Bucket not found$/);
  });
});
