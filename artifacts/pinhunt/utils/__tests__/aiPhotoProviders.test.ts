import {
  AI_PHOTO_CONSENT_COPY, AI_PHOTO_CONSENT_VERSION, AI_PHOTO_PROVIDER_IDS,
  aiPhotoConsentBody, aiPhotoConsentVersion, normalizeAiPhotoProviders,
} from '../aiPhotoConsent';

// The real loader (jest.setup.js mocks it for every other test).
const { loadAiPhotoProviders, resetAiPhotoProvidersCache } = jest.requireActual('../aiPhotoProviders') as typeof import('../aiPhotoProviders');

const ALL = [...AI_PHOTO_PROVIDER_IDS];

describe('consent text (#1174)', () => {
  it('the full list gives the copy agreed on #501, word for word', () => {
    expect(aiPhotoConsentBody(ALL)).toBe(AI_PHOTO_CONSENT_COPY.body);
  });

  it('names only the live providers', () => {
    expect(aiPhotoConsentBody(['openai', 'google_vision', 'pixian'])).toBe(
      'To identify your pin, PinHunt sends your photo to OpenAI and Google Cloud Vision. To tidy up photos you add to the catalogue, we send them to Pixian. Please photograph only the pin, and avoid faces, addresses or other personal details.',
    );
    const openaiOnly = aiPhotoConsentBody(['openai']);
    expect(openaiOnly).toBe('To identify your pin, PinHunt sends your photo to OpenAI. Please photograph only the pin, and avoid faces, addresses or other personal details.');
    for (const name of ['Google', 'Vertex', 'Pixian']) expect(openaiOnly).not.toContain(name);
  });

  it('drops unknown ids and falls back to the full list when nothing known is left', () => {
    expect(normalizeAiPhotoProviders(['pixian', 'someone_new', 'openai', 'openai'])).toEqual(['openai', 'pixian']);
    expect(normalizeAiPhotoProviders([])).toEqual(ALL);
    expect(normalizeAiPhotoProviders(['someone_new'])).toEqual(ALL);
    expect(normalizeAiPhotoProviders(null)).toEqual(ALL);
  });
});

describe('consent version (#1174)', () => {
  it('the full list keeps the plain copy version, so earlier permissions stay valid', () => {
    expect(aiPhotoConsentVersion(ALL)).toBe(AI_PHOTO_CONSENT_VERSION);
  });

  it('changes whenever the list changes, whatever order the server sends', () => {
    const a = aiPhotoConsentVersion(['openai', 'google_vision', 'pixian']);
    expect(a).toBe(`${AI_PHOTO_CONSENT_VERSION}:openai+google_vision+pixian`);
    expect(aiPhotoConsentVersion(['pixian', 'google_vision', 'openai'])).toBe(a);
    expect(aiPhotoConsentVersion(['openai', 'pixian'])).not.toBe(a);
    expect(a).not.toBe(AI_PHOTO_CONSENT_VERSION);
  });
});

describe('loadAiPhotoProviders', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    resetAiPhotoProvidersCache();
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  const answer = (body: unknown, ok = true) => fetchMock.mockResolvedValueOnce({ ok, json: () => Promise.resolve(body) });

  it('uses the server list and keeps it for the session', async () => {
    answer({ providers: ['pixian', 'openai'] });
    expect(await loadAiPhotoProviders()).toEqual(['openai', 'pixian']);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/ai-photo-providers$/), expect.anything());
    expect(await loadAiPhotoProviders()).toEqual(['openai', 'pixian']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the full list when the server is unreachable, and asks again next time', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await loadAiPhotoProviders()).toEqual(ALL);
    answer({ providers: ['openai'] });
    expect(await loadAiPhotoProviders()).toEqual(['openai']);
  });

  it('falls back to the full list on an error status or a malformed answer', async () => {
    answer({}, false);
    expect(await loadAiPhotoProviders()).toEqual(ALL);
    answer({ providers: 'openai' });
    expect(await loadAiPhotoProviders()).toEqual(ALL);
  });

  it('falls back to the full list when the server takes too long', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockReturnValueOnce(new Promise(() => {}));
      const pending = loadAiPhotoProviders();
      jest.advanceTimersByTime(5_000);
      expect(await pending).toEqual(ALL);
    } finally {
      jest.useRealTimers();
    }
  });
});
