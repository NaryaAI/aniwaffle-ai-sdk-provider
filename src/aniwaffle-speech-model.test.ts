import {
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
} from '@ai-sdk/provider-utils';
import { createTestServer } from '@ai-sdk/test-server/with-vitest';
import { generateSpeech } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAniwaffle } from './aniwaffle-provider';
import { AniwaffleSpeechModel } from './aniwaffle-speech-model';

vi.mock('./version', () => ({
  VERSION: '0.0.0-test',
}));

const SPEECH_URL = 'https://aniwaffle.com/v1/audio/speech';
const TTS_URL = 'https://aniwaffle.com/v1/tts';

const provider = createAniwaffle({ apiKey: 'test-api-key' });
const model = provider.speech('waffle:0.1-flash-preview');

const server = createTestServer({
  [SPEECH_URL]: {},
  [TTS_URL]: {},
});

function prepareAudioResponse(
  url: typeof SPEECH_URL | typeof TTS_URL,
  headers: Record<string, string> = {},
) {
  const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
  server.urls[url].response = {
    type: 'binary',
    headers: { 'content-type': 'audio/mpeg', ...headers },
    body: Buffer.from(audio),
  };
  return audio;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('AniwaffleSpeechModel', () => {
  describe('doGenerate', () => {
    it('should speak mp3 with the default voice and keep tags in the text', async () => {
      const audio = prepareAudioResponse(SPEECH_URL);
      const text = '<happy>おかえり！</happy> [laughing]';

      const result = await model.doGenerate({ text });

      expect(new Uint8Array(result.audio as Uint8Array)).toStrictEqual(audio);
      expect(result.warnings).toStrictEqual([]);
      expect(await server.calls[0]!.requestBodyJson).toStrictEqual({
        model: 'waffle:0.1-flash-preview',
        voice: 'builtin_voice_068',
        input: text,
        response_format: 'mp3',
      });
    });

    it('should request wav', async () => {
      prepareAudioResponse(SPEECH_URL, { 'content-type': 'audio/wav' });

      const { warnings } = await model.doGenerate({
        text: 'Hi',
        outputFormat: 'WAV',
      });

      expect(warnings).toStrictEqual([]);
      expect(await server.calls[0]!.requestBodyJson).toMatchObject({
        response_format: 'wav',
      });
    });

    it('should speak brackets that are not tags', async () => {
      prepareAudioResponse(SPEECH_URL);

      await model.doGenerate({
        text: 'Press [Enter]. <happy>Done!</happy>',
      });

      expect(await server.calls[0]!.requestBodyJson).toMatchObject({
        input: 'Press \\[Enter]. <happy>Done!</happy>',
      });
    });

    it('should pass headers', async () => {
      prepareAudioResponse(SPEECH_URL);
      const provider = createAniwaffle({
        apiKey: 'test-api-key',
        headers: { 'Custom-Provider-Header': 'provider-value' },
      });

      await provider.speech('waffle:0.1-preview').doGenerate({
        text: 'Hi',
        headers: { 'Idempotency-Key': 'line-1', 'user-agent': 'ai/7' },
      });

      expect(server.calls[0]!.requestHeaders).toMatchObject({
        authorization: 'Bearer test-api-key',
        'custom-provider-header': 'provider-value',
        'idempotency-key': 'line-1',
        'x-aniwaffle-client': 'ai-sdk/0.0.0-test',
      });
      expect(server.calls[0]!.requestUserAgent).toContain(
        'ai/7 aniwaffle-ai-sdk-provider/0.0.0-test',
      );
    });

    it.each([
      ['pcm', 'pcm_24000'],
      ['pcm_44100', 'pcm_44100'],
      ['aac', 'aac_44100_128'],
    ])('should request %s as %s', async (outputFormat, expected) => {
      prepareAudioResponse(TTS_URL);

      const { warnings } = await model.doGenerate({ text: 'Hi', outputFormat });

      expect(warnings).toStrictEqual([]);
      expect(await server.calls[0]!.requestBodyJson).toMatchObject({
        output_format: expected,
      });
    });

    it('should pass provider options with pcm', async () => {
      prepareAudioResponse(TTS_URL);

      const { warnings } = await provider
        .speech('waffle:0.1-stereo-preview')
        .doGenerate({
          voice: 'v1',
          text: 'Hi',
          outputFormat: 'pcm_48000',
          providerOptions: {
            aniwaffle: {
              realtime: true,
              contextId: 'c',
              partnerSessionId: 's',
            },
          },
        });

      expect(warnings).toStrictEqual([]);
      expect(await server.calls[0]!.requestBodyJson).toStrictEqual({
        model: 'waffle:0.1-stereo-preview',
        voice_id: 'v1',
        text: 'Hi',
        output_format: 'pcm_48000',
        realtime: true,
        context_id: 'c',
        partner_session_id: 's',
      });
    });

    it('should warn about everything it cannot apply', async () => {
      prepareAudioResponse(SPEECH_URL);

      const { warnings } = await model.doGenerate({
        text: 'Hi',
        outputFormat: 'opus',
        speed: 2,
        instructions: 'Slowly',
        language: 'en',
        providerOptions: { aniwaffle: { realtime: true } },
      });

      expect(await server.calls[0]!.requestBodyJson).toStrictEqual({
        model: 'waffle:0.1-flash-preview',
        voice: 'builtin_voice_068',
        input: 'Hi',
        response_format: 'mp3',
      });
      expect(
        warnings.map(warning => 'feature' in warning && warning.feature),
      ).toStrictEqual([
        'instructions',
        'speed',
        'language',
        'outputFormat',
        'providerOptions.aniwaffle.realtime',
      ]);
    });

    it('should warn about an unknown provider option', async () => {
      prepareAudioResponse(TTS_URL);

      const { warnings } = await model.doGenerate({
        text: 'Hi',
        outputFormat: 'pcm',
        providerOptions: { aniwaffle: { realTime: true } },
      });

      expect(warnings).toStrictEqual([
        {
          type: 'unsupported',
          feature: 'providerOptions.aniwaffle.realTime',
          details:
            'Unknown option. The options are realtime, contextId, partnerSessionId.',
        },
      ]);
    });

    it.each([{ realtime: 'yes' }, { contextId: 'x'.repeat(201) }])(
      'should refuse invalid provider options and name the limits',
      async aniwaffle => {
        await expect(
          model.doGenerate({ text: 'Hi', providerOptions: { aniwaffle } }),
        ).rejects.toThrow(
          /invalid aniwaffle provider options.*contextId has up to 200/,
        );
        expect(server.calls).toHaveLength(0);
      },
    );

    it('should return metadata from the response headers', async () => {
      prepareAudioResponse(SPEECH_URL, {
        'x-request-id': 'rq_1',
        'x-audio-format': 'mp3',
        'x-audio-channels': '1',
        'x-audio-duration-ms': '1520',
        'x-billed-audio-ms': '1500',
        'x-cost-usd': '0.000307',
      });

      const { providerMetadata } = await model.doGenerate({ text: 'Hi' });

      expect(providerMetadata).toStrictEqual({
        aniwaffle: {
          requestId: 'rq_1',
          format: 'mp3',
          channels: 1,
          audioDurationMs: 1520,
          billedAudioMs: 1500,
          costUsd: 0.000307,
        },
      });
    });

    it('should include the request and response data', async () => {
      prepareAudioResponse(SPEECH_URL, { 'x-request-id': 'rq_1' });
      const testDate = new Date(0);
      const model = new AniwaffleSpeechModel('waffle:0.1-preview', {
        provider: 'test-provider',
        baseURL: 'https://aniwaffle.com/v1',
        headers: async () => ({}),
        _internal: { currentDate: () => testDate },
      });

      const { request, response } = await model.doGenerate({ text: 'Hi' });

      expect(JSON.parse(request!.body as string).input).toBe('Hi');
      expect(response).toMatchObject({
        timestamp: testDate,
        modelId: 'waffle:0.1-preview',
        headers: { 'x-request-id': 'rq_1' },
      });
    });

    it.each([
      ['a web page', 'text/html', '<html>secret</html>', /not audio/],
      ['json', 'application/json', '{"a":"secret"}', /not audio/],
      ['an empty file', 'audio/mpeg', '', /no audio/],
    ])('should refuse %s', async (_, type, body, message) => {
      const provider = createAniwaffle({
        apiKey: 'test-api-key',
        fetch: async () =>
          new Response(body, { headers: { 'content-type': type } }),
      });

      const error = await Promise.resolve(
        provider.speech('waffle:0.1-preview').doGenerate({ text: 'Hi' }),
      ).catch(error => error);

      expect(error.message).toMatch(message);
      expect(JSON.stringify(error)).not.toContain('secret');
    });

    it.each([
      ['mp3', 200],
      ['wav', 1024],
    ])('should limit the size of %s', async (outputFormat, mebibytes) => {
      const provider = createAniwaffle({
        apiKey: 'test-api-key',
        fetch: async () =>
          new Response('x', {
            headers: {
              'content-type': 'audio/mpeg',
              'content-length': String(mebibytes * 1024 * 1024 + 1),
            },
          }),
      });

      await expect(
        provider
          .speech('waffle:0.1-preview')
          .doGenerate({ text: 'Hi', outputFormat }),
      ).rejects.toThrow(`larger than ${mebibytes} MiB`);
    });

    it('should refuse a redirect', async () => {
      const fetch = vi.fn<typeof globalThis.fetch>(
        async () =>
          new Response(null, {
            status: 307,
            headers: { location: 'https://other.example' },
          }),
      );
      const provider = createAniwaffle({ apiKey: 'test-api-key', fetch });

      await expect(
        provider.speech('waffle:0.1-preview').doGenerate({ text: 'Hi' }),
      ).rejects.toThrow(/does not follow redirects/);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]![1]!.redirect).toBe('manual');
    });

    it('should not send a request that is already aborted', async () => {
      await expect(
        model.doGenerate({ text: 'Hi', abortSignal: AbortSignal.abort() }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(server.calls).toHaveLength(0);
    });
  });

  describe('generateSpeech', () => {
    it('should detect the media type', async () => {
      prepareAudioResponse(SPEECH_URL);

      const { audio } = await generateSpeech({ model, text: 'Hi' });

      expect(audio.mediaType).toBe('audio/mpeg');
    });

    it('should retry a busy answer', async () => {
      server.urls[SPEECH_URL].response = [
        {
          type: 'error',
          status: 429,
          headers: { 'retry-after-ms': '1' },
          body: JSON.stringify({ code: 'rate_limited', retryable: true }),
        },
        {
          type: 'binary',
          headers: { 'content-type': 'audio/mpeg' },
          body: Buffer.from([0xff, 0xfb, 0x90, 0x64]),
        },
      ];

      await generateSpeech({ model, text: 'Hi' });

      expect(server.calls).toHaveLength(2);
    });

    it('should not repeat a request that the api calls final', async () => {
      server.urls[SPEECH_URL].response = {
        type: 'error',
        status: 500,
        body: JSON.stringify({ code: 'internal_error', retryable: false }),
      };

      await expect(generateSpeech({ model, text: 'Hi' })).rejects.toThrow(
        /internal_error/,
      );
      expect(server.calls).toHaveLength(1);
    });
  });

  describe('workflow serialization', () => {
    it('should store no key and use the current one after restoring', async () => {
      prepareAudioResponse(SPEECH_URL);
      vi.stubEnv('ANIWAFFLE_API_KEY', 'old-key');
      const model = createAniwaffle({ fetch: globalThis.fetch }).speech(
        'waffle:0.1-preview',
      ) as AniwaffleSpeechModel;

      const stored = JSON.stringify(
        AniwaffleSpeechModel[WORKFLOW_SERIALIZE](model),
      );
      expect(JSON.parse(stored)).toStrictEqual({
        modelId: 'waffle:0.1-preview',
        config: {
          provider: 'aniwaffle.speech',
          baseURL: 'https://aniwaffle.com/v1',
        },
      });

      vi.stubEnv('ANIWAFFLE_API_KEY', 'new-key');
      const restored = AniwaffleSpeechModel[WORKFLOW_DESERIALIZE](
        JSON.parse(stored),
      );
      await restored.doGenerate({ text: 'Hi' });

      expect(restored.modelId).toBe('waffle:0.1-preview');
      expect(server.calls[0]!.requestHeaders).toMatchObject({
        authorization: 'Bearer new-key',
        'x-aniwaffle-client': 'ai-sdk/0.0.0-test',
      });
    });

    it.each([
      { apiKey: 'secret-key' },
      { apiKey: () => 'secret-key' },
      { headers: { 'X-Secret': 'secret-key' } },
    ])('should refuse to store a key or header set in code', settings => {
      const model = createAniwaffle(settings).speech(
        'waffle:0.1-preview',
      ) as AniwaffleSpeechModel;

      expect(() => AniwaffleSpeechModel[WORKFLOW_SERIALIZE](model)).toThrow(
        /Set the ANIWAFFLE_API_KEY environment variable instead/,
      );
      expect(JSON.stringify(model)).not.toContain('secret-key');
    });
  });
});
