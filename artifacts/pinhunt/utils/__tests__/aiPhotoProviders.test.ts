import {
  AI_PHOTO_CONSENT_COPY, AI_PHOTO_CONSENT_VERSION, AI_PHOTO_PROVIDER_IDS,
  aiPhotoConsentBody, aiPhotoConsentVersion, normalizeAiPhotoProviders,
} from '../aiPhotoConsent';

// The real loader (jest.setup.js mocks it for every other test).
const { loadAiPhotoProviders, resetAiPhotoProvidersCache, PROVIDERS_TIMEOUT_MS } = jest.requireActual('../aiPhotoProviders') as typeof import('../aiPhotoProviders');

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

  it('aborts the request after the timeout and falls back to the full list', async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      // Like a real fetch: never answers, rejects only when aborted.
      fetchMock.mockImplementationOnce((_url: string, init?: { signal?: AbortSignal }) => {
        signal = init?.signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      });
      const pending = loadAiPhotoProviders();
      expect(signal?.aborted).toBe(false);
      jest.advanceTimersByTime(PROVIDERS_TIMEOUT_MS - 1);
      expect(signal?.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(signal?.aborted).toBe(true);
      expect(await pending).toEqual(ALL);
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears the timeout once the server answers', async () => {
    jest.useFakeTimers();
    try {
      answer({ providers: ['openai'] });
      expect(await loadAiPhotoProviders()).toEqual(['openai']);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
