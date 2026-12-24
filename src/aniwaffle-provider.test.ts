import { NoSuchModelError } from '@ai-sdk/provider';
import { createTestServer } from '@ai-sdk/test-server/with-vitest';
import { createProviderRegistry } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAniwaffle } from './aniwaffle-provider';
import { AniwaffleSpeechModel } from './aniwaffle-speech-model';

vi.mock('./version', () => ({
  VERSION: '0.0.0-test',
}));

const server = createTestServer({
  'https://aniwaffle.com/v1/voices': {},
});

describe('createAniwaffle', () => {
  const provider = createAniwaffle({ apiKey: 'test-api-key' });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should create speech models', () => {
    const id = 'waffle:0.1-flash-preview';

    expect(provider.speech(id)).toBeInstanceOf(AniwaffleSpeechModel);
    expect(provider.speechModel(id)).toBeInstanceOf(AniwaffleSpeechModel);
    expect(provider(id).speech).toBeInstanceOf(AniwaffleSpeechModel);
  });

  it('should expose the speech model id and provider', () => {
    const model = provider.speech('waffle:0.1-preview');

    expect(model.modelId).toBe('waffle:0.1-preview');
    expect(model.provider).toBe('aniwaffle.speech');
    expect(model.specificationVersion).toBe('v4');
  });

  it('should refuse model ids that are not Aniwaffle models', () => {
    expect(() => provider.speech('tts-1')).toThrow(/start with "waffle:"/);
  });

  it('should throw for unsupported model types', () => {
    expect(() => provider.languageModel('x')).toThrow(NoSuchModelError);
    expect(() => provider.embeddingModel('x')).toThrow(NoSuchModelError);
    expect(() => provider.imageModel('x')).toThrow(NoSuchModelError);
  });

  it('should report specification version v4', () => {
    expect(provider.specificationVersion).toBe('v4');
  });

  it('should work in a provider registry, although model ids hold a colon', () => {
    const registry = createProviderRegistry({ aniwaffle: provider });
    const model = registry.speechModel('aniwaffle:waffle:0.1-preview');

    expect(model.modelId).toBe('waffle:0.1-preview');
  });

  it('should need an api key only when a request is made', async () => {
    vi.stubEnv('ANIWAFFLE_API_KEY', undefined);
    const model = createAniwaffle().speech('waffle:0.1-preview');

    await expect(model.doGenerate({ text: 'Hi' })).rejects.toThrow(
      /ANIWAFFLE_API_KEY/,
    );
  });

  describe('listVoices', () => {
    it('should list the voices of the workspace', async () => {
      server.urls['https://aniwaffle.com/v1/voices'].response = {
        type: 'json-value',
        body: {
          voices: [
            {
              id: 'a',
              name: 'A',
              capabilities: ['tts'],
              commercial_use: 'allowed',
            },
            { id: 'b', name: 'B', extra: 1 },
          ],
        },
      };

      expect(await provider.listVoices()).toStrictEqual([
        { id: 'a', name: 'A', capabilities: ['tts'], commercialUse: 'allowed' },
        { id: 'b', name: 'B', capabilities: [], commercialUse: 'unspecified' },
      ]);
      expect(server.calls[0]!.requestHeaders.authorization).toBe(
        'Bearer test-api-key',
      );
      expect(server.calls[0]!.requestUserAgent).toContain(
        'aniwaffle-ai-sdk-provider/0.0.0-test',
      );
    });
  });
});
