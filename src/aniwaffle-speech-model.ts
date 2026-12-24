import {
  APICallError,
  InvalidArgumentError,
  type Experimental_SpeechModelV4StreamOptions as SpeechModelV4StreamOptions,
  type Experimental_SpeechModelV4StreamResult as SpeechModelV4StreamResult,
  type Experimental_StreamingSpeechModelV4 as StreamingSpeechModelV4,
  type SharedV4AudioFormat,
  type SharedV4Warning,
  type SpeechModelV4CallOptions,
  type SpeechModelV4Result,
} from '@ai-sdk/provider';
import {
  combineHeaders,
  lazySchema,
  parseProviderOptions,
  postJsonToApi,
  SerializationError,
  toWebSocketUrl,
  withUserAgentSuffix,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
  zodSchema,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';
import {
  createRequestHeaders,
  withoutRedirects,
  type AniwaffleConfig,
} from './aniwaffle-config';
import { createFailedResponseHandler, getSecrets } from './aniwaffle-error';
import { aniwaffleProviderOptions } from './aniwaffle-model-catalog';
import {
  createAudioResponseHandler,
  createJsonResponseHandler,
  getMaxAudioBytes,
} from './aniwaffle-response';
import type {
  AniwaffleCompatibleSpeechAPITypes,
  AniwaffleNativeFormat,
  AniwaffleSpeechAPITypes,
  AniwaffleSpeechRequest,
} from './aniwaffle-speech-api-types';
import {
  aniwaffleSpeechModelOptionsSchema,
  type AniwaffleSpeechModelOptions,
} from './aniwaffle-speech-model-options';
import type { AniwaffleSpeechModelId } from './aniwaffle-speech-options';
import { createAniwaffleSpeechStream } from './aniwaffle-speech-stream';
import { escapeMarkup } from './aniwaffle-speech-text';
import { VERSION } from './version';

const MAX_TOKEN_BYTES = 64 * 1024;
const DEFAULT_VOICE = 'builtin_voice_068'; // Kohana

const NATIVE_FORMATS: Record<string, AniwaffleNativeFormat | undefined> = {
  pcm: 'pcm_24000',
  pcm_24000: 'pcm_24000',
  pcm_44100: 'pcm_44100',
  pcm_48000: 'pcm_48000',
  aac: 'aac_44100_128',
  aac_44100_128: 'aac_44100_128',
};

const streamTokenSchema = lazySchema(() =>
  zodSchema(z.object({ token: z.string() })),
);

/**
 * `generateSpeech` repeats a request whose answer got lost, and Aniwaffle may
 * have charged for it by then. All attempts of one call pass the same headers
 * object, so they find the same key here, and Aniwaffle charges only once.
 */
const idempotencyKeys = new WeakMap<object, Map<string, string>>();

function getIdempotencyKey(body: string, callHeaders: object = {}): string {
  const keys = idempotencyKeys.get(callHeaders) ?? new Map<string, string>();
  const key = keys.get(body) ?? crypto.randomUUID();
  idempotencyKeys.set(callHeaders, keys.set(body, key));
  return key;
}

export class AniwaffleSpeechModel implements StreamingSpeechModelV4 {
  readonly specificationVersion = 'v4';

  get provider(): string {
    return this.config.provider;
  }

  /** Workflow state is stored, so it must never hold the key or a header. */
  static [WORKFLOW_SERIALIZE](model: AniwaffleSpeechModel) {
    const { provider, baseURL, headers } = model.config;
    if (headers != null) {
      throw new SerializationError({
        message:
          'An Aniwaffle model with `apiKey` or `headers` set in code cannot be passed between workflow steps, because they would be stored with the workflow. Set the ANIWAFFLE_API_KEY environment variable instead, or create the model inside the step.',
      });
    }
    return { modelId: model.modelId, config: { provider, baseURL } };
  }

  static [WORKFLOW_DESERIALIZE](options: {
    modelId: AniwaffleSpeechModelId;
    config: AniwaffleConfig;
  }) {
    return new AniwaffleSpeechModel(options.modelId, options.config);
  }

  constructor(
    readonly modelId: AniwaffleSpeechModelId,
    private readonly config: AniwaffleConfig,
  ) {
    // The MP3 endpoint would quietly use the workspace's default model instead.
    if (!modelId.startsWith('waffle:')) {
      throw new InvalidArgumentError({
        argument: 'modelId',
        message: `Aniwaffle model IDs start with "waffle:", for example "waffle:0.1-flash-preview". Received "${modelId}".`,
      });
    }
  }

  // Added here because `ai` sends its own user agent with every call, which
  // would replace one that is set on the provider.
  private async getHeaders(callHeaders?: Record<string, string | undefined>) {
    const getProviderHeaders =
      this.config.headers ??
      createRequestHeaders({ baseURL: this.config.baseURL });
    return withUserAgentSuffix(
      combineHeaders(await getProviderHeaders(), callHeaders),
      `aniwaffle-ai-sdk-provider/${VERSION}`,
    );
  }

  private async getArgs(options: SpeechModelV4CallOptions) {
    const { voice = DEFAULT_VOICE, outputFormat = 'mp3' } = options;
    const text = escapeMarkup(options.text);
    const aniwaffleOptions = await parseOptions(options.providerOptions);
    const warnings = getUnsupportedWarnings(options);

    const nativeFormat = NATIVE_FORMATS[outputFormat.toLowerCase()];
    if (nativeFormat != null) {
      const requestBody: AniwaffleSpeechAPITypes = {
        model: this.modelId,
        voice_id: voice,
        text,
        output_format: nativeFormat,
        ...toRequestFields(aniwaffleOptions),
      };
      return { path: '/tts', requestBody, warnings };
    }

    const isWav = outputFormat.toLowerCase() === 'wav';
    if (!isWav && outputFormat.toLowerCase() !== 'mp3') {
      warnings.push({
        type: 'unsupported',
        feature: 'outputFormat',
        details: `Aniwaffle does not support the output format "${outputFormat}". Falling back to mp3. Supported formats are mp3, wav, aac, pcm, pcm_44100 and pcm_48000.`,
      });
    }
    for (const option of Object.keys(aniwaffleOptions)) {
      warnings.push({
        type: 'unsupported',
        feature: `providerOptions.aniwaffle.${option}`,
        details: `${option} only applies to aac and pcm output. The option was ignored.`,
      });
    }
    const requestBody: AniwaffleCompatibleSpeechAPITypes = {
      model: this.modelId,
      voice,
      input: text,
      response_format: isWav ? 'wav' : 'mp3',
    };
    return { path: '/audio/speech', requestBody, warnings };
  }

  async doGenerate(
    options: SpeechModelV4CallOptions,
  ): Promise<SpeechModelV4Result> {
    const timestamp = new Date();
    const { path, requestBody, warnings } = await this.getArgs(options);

    const body = JSON.stringify(requestBody);
    const headers = await this.getHeaders(options.headers);
    headers['idempotency-key'] ??= getIdempotencyKey(body, options.headers);
    const format =
      'output_format' in requestBody
        ? requestBody.output_format
        : requestBody.response_format;

    const { value: audio, responseHeaders } = await postJsonToApi({
      url: `${this.config.baseURL}${path}`,
      headers,
      body: requestBody,
      failedResponseHandler: createFailedResponseHandler(getSecrets(headers)),
      successfulResponseHandler: createAudioResponseHandler(
        getMaxAudioBytes(format),
      ),
      abortSignal: options.abortSignal,
      fetch: withoutRedirects(this.config.fetch),
    });

    return {
      audio,
      warnings,
      request: { body },
      response: {
        timestamp,
        modelId: this.modelId,
        headers: responseHeaders,
      },
      providerMetadata: { aniwaffle: readMetadata(responseHeaders ?? {}) },
    };
  }

  async doStream(
    options: SpeechModelV4StreamOptions,
  ): Promise<SpeechModelV4StreamResult> {
    const url = `${this.config.baseURL}/tts/stream`;
    // One deadline from the token request to the open socket, which clears it.
    const setup = new AbortController();
    const setupTimer = setTimeout(() => {
      const message = 'The Aniwaffle stream did not open within 30 seconds.';
      setup.abort(new APICallError({ message, url, requestBodyValues: {} }));
    }, 30_000);
    const abortSignal = options.abortSignal
      ? AbortSignal.any([setup.signal, options.abortSignal])
      : setup.signal;
    try {
      const timestamp = new Date();
      const aniwaffleOptions = await parseOptions(options.providerOptions);
      const voice = options.voice ?? DEFAULT_VOICE;
      const request: AniwaffleSpeechRequest = {
        model: this.modelId,
        voice_id: voice,
        output_format: toStreamFormat(options.outputFormat),
        ...toRequestFields(aniwaffleOptions),
      };

      // The built-in WebSocket cannot send an Authorization header. A stream
      // token keeps the key out of the URL, and a refused key or an empty
      // balance is reported here with its reason instead of as a failed handshake.
      const headers = await this.getHeaders(options.headers);
      const secrets = getSecrets(headers);
      const { value } = await postJsonToApi({
        url: `${this.config.baseURL}/tts/stream-tokens`,
        headers,
        body: {},
        failedResponseHandler: createFailedResponseHandler(secrets),
        successfulResponseHandler: createJsonResponseHandler(
          streamTokenSchema,
          MAX_TOKEN_BYTES,
        ),
        abortSignal,
        fetch: withoutRedirects(this.config.fetch),
      });

      return {
        stream: createAniwaffleSpeechStream({
          url: toWebSocketUrl(url),
          token: value.token,
          secrets,
          request,
          text: options.text,
          voice,
          warnings: getUnsupportedWarnings(options),
          abortSignal,
          setupTimer,
          includeRawChunks: options.includeRawChunks,
        }),
        request: { body: request },
        response: { timestamp, modelId: this.modelId },
      };
    } catch (error) {
      clearTimeout(setupTimer);
      // The text stream belongs to the provider once doStream is called. Not
      // awaited, because a source may take forever to stop.
      void options.text.cancel(error).catch(() => {});
      throw error;
    }
  }
}

async function parseOptions(
  providerOptions: SpeechModelV4CallOptions['providerOptions'],
): Promise<AniwaffleSpeechModelOptions> {
  try {
    return (
      (await parseProviderOptions({
        provider: 'aniwaffle',
        providerOptions,
        schema: aniwaffleSpeechModelOptionsSchema,
      })) ?? {}
    );
  } catch (cause) {
    throw new InvalidArgumentError({
      argument: 'providerOptions',
      message:
        'invalid aniwaffle provider options: realtime is true or false, contextId has up to 200 characters, and partnerSessionId has 1 to 200 characters.',
      cause,
    });
  }
}

function toRequestFields(options: AniwaffleSpeechModelOptions) {
  return {
    ...(options.realtime != null && { realtime: options.realtime }),
    ...(options.contextId != null && { context_id: options.contextId }),
    ...(options.partnerSessionId != null && {
      partner_session_id: options.partnerSessionId,
    }),
  };
}

function toStreamFormat(
  format: SharedV4AudioFormat | undefined,
): AniwaffleNativeFormat {
  if (format == null) return 'pcm_24000';
  // JavaScript callers may pass a string, as `generateSpeech` takes it.
  const type = String(format.type).split(';')[0]?.trim().toLowerCase();
  if (type === 'audio/pcm') {
    const native = NATIVE_FORMATS[`pcm_${format.rate ?? 24000}`];
    if (native) return native;
  }
  if (type === 'audio/aac' && (format.rate ?? 44100) === 44100) {
    return 'aac_44100_128';
  }
  throw new InvalidArgumentError({
    argument: 'outputFormat',
    message: `Aniwaffle cannot stream ${JSON.stringify(format)}. Use audio/pcm at 24000, 44100 or 48000 Hz, or audio/aac.`,
  });
}

function getUnsupportedWarnings(
  options: Pick<
    SpeechModelV4CallOptions,
    'instructions' | 'speed' | 'language' | 'providerOptions'
  >,
): SharedV4Warning[] {
  const warnings: SharedV4Warning[] = [];
  const tags =
    'Write tags in the text instead, such as <happy>…</happy>. See https://aniwaffle.com/docs/emotion-tags';
  if (options.instructions != null) {
    warnings.push({
      type: 'unsupported',
      feature: 'instructions',
      details: tags,
    });
  }
  if (options.speed != null) {
    warnings.push({ type: 'unsupported', feature: 'speed' });
  }
  if (options.language != null && options.language !== 'auto') {
    warnings.push({
      type: 'unsupported',
      feature: 'language',
      details: 'Aniwaffle reads the language from the text.',
    });
  }
  const knownOptions = Object.keys(aniwaffleProviderOptions.speech);
  for (const option of Object.keys(options.providerOptions?.aniwaffle ?? {})) {
    if (knownOptions.includes(option)) continue;
    warnings.push({
      type: 'unsupported',
      feature: `providerOptions.aniwaffle.${option}`,
      details: `Unknown option. The options are ${knownOptions.join(', ')}.`,
    });
  }
  return warnings;
}

function readMetadata(headers: Record<string, string>) {
  const number = (key: string, value: string | undefined) =>
    value && Number.isFinite(Number(value)) ? { [key]: Number(value) } : {};
  const requestId = headers['x-request-id'];
  const format = headers['x-audio-format'];
  return {
    ...(requestId && { requestId }),
    ...(format && { format }),
    ...number('channels', headers['x-audio-channels']),
    ...number('audioDurationMs', headers['x-audio-duration-ms']),
    ...number('billedAudioMs', headers['x-billed-audio-ms']),
    ...number('costUsd', headers['x-cost-usd']),
  };
}
