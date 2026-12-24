import {
  NoSuchModelError,
  type Experimental_StreamingSpeechModelV4 as StreamingSpeechModelV4,
  type ExtensibleProviderOptions,
  type ProviderV4,
  type WithProviderOptions,
} from '@ai-sdk/provider';
import {
  createJsonResponseHandler,
  getFromApi,
  lazySchema,
  loadApiKey,
  resolveWith,
  withoutTrailingSlash,
  withUserAgentSuffix,
  zodSchema,
  type FetchFunction,
  type Resolvable,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';
import { aniwaffleFailedResponseHandler } from './aniwaffle-error';
import { AniwaffleSpeechModel } from './aniwaffle-speech-model';
import type { AniwaffleSpeechModelOptions } from './aniwaffle-speech-model-options';
import type { AniwaffleSpeechModelId } from './aniwaffle-speech-options';
import { VERSION } from './version';

type AniwaffleTypedModel<MODEL, OPTIONS> = WithProviderOptions<
  MODEL,
  { aniwaffle?: ExtensibleProviderOptions<OPTIONS> }
>;

type SpeechModel = AniwaffleTypedModel<
  StreamingSpeechModelV4,
  AniwaffleSpeechModelOptions
>;

export type AniwaffleVoice = {
  /** Pass it as `voice`. */
  id: string;
  name: string;
  /** `voice_tags` means the voice acts out tags such as `<happy>…</happy>`. */
  capabilities: string[];
  /** Whether audio made with this voice may be used commercially. */
  commercialUse: 'allowed' | 'prohibited' | 'unspecified' | (string & {});
};

export interface AniwaffleProvider extends ProviderV4 {
  (
    modelId: AniwaffleSpeechModelId,
    settings?: {},
  ): {
    speech: AniwaffleTypedModel<
      AniwaffleSpeechModel,
      AniwaffleSpeechModelOptions
    >;
  };

  /** Creates a model for speech generation. */
  speech(modelId: AniwaffleSpeechModelId): SpeechModel;

  /** Creates a model for speech generation. */
  speechModel(modelId: AniwaffleSpeechModelId): SpeechModel;

  /** Lists the voices your workspace can use. */
  listVoices(options?: {
    abortSignal?: AbortSignal;
  }): Promise<AniwaffleVoice[]>;
}

export interface AniwaffleProviderSettings {
  /**
   * API key for authenticating requests. May be a string, promise, or a
   * synchronous/asynchronous callback called before each request.
   * Defaults to the `ANIWAFFLE_API_KEY` environment variable.
   */
  apiKey?: Resolvable<string>;

  /** Defaults to `https://aniwaffle.com/v1`. For Japan, use `https://jp.aniwaffle.com/v1`. */
  baseURL?: string;

  /** Custom headers to include in the requests. */
  headers?: Record<string, string>;

  /** Custom fetch implementation. Streamed audio uses the global `WebSocket` instead. */
  fetch?: FetchFunction;
}

const voicesSchema = lazySchema(() =>
  zodSchema(
    z.object({
      voices: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          capabilities: z.array(z.string()).nullish(),
          commercial_use: z.string().nullish(),
        }),
      ),
    }),
  ),
);

/** Create an Aniwaffle provider instance. */
export function createAniwaffle(
  options: AniwaffleProviderSettings = {},
): AniwaffleProvider {
  const baseURL =
    withoutTrailingSlash(options.baseURL) ?? 'https://aniwaffle.com/v1';

  // Read at call time, so importing the default provider never needs a key.
  const getHeaders = () =>
    resolveWith(options.apiKey, apiKey => ({
      Authorization: `Bearer ${loadApiKey({
        apiKey,
        environmentVariableName: 'ANIWAFFLE_API_KEY',
        description: 'Aniwaffle',
      })}`,
      'X-Aniwaffle-Client': `ai-sdk/${VERSION}`,
      ...options.headers,
    }));

  const createSpeechModel = (modelId: AniwaffleSpeechModelId) =>
    new AniwaffleSpeechModel(modelId, {
      provider: 'aniwaffle.speech',
      baseURL,
      headers: getHeaders,
      fetch: options.fetch,
    });

  const provider = function (modelId: AniwaffleSpeechModelId) {
    return { speech: createSpeechModel(modelId) };
  };

  provider.specificationVersion = 'v4' as const;
  provider.speech = createSpeechModel;
  provider.speechModel = createSpeechModel;

  provider.listVoices = async ({
    abortSignal,
  }: { abortSignal?: AbortSignal } = {}): Promise<AniwaffleVoice[]> => {
    const { value } = await getFromApi({
      url: `${baseURL}/voices`,
      headers: withUserAgentSuffix(
        await getHeaders(),
        `aniwaffle-ai-sdk-provider/${VERSION}`,
      ),
      failedResponseHandler: aniwaffleFailedResponseHandler,
      successfulResponseHandler: createJsonResponseHandler(voicesSchema),
      abortSignal,
      fetch: options.fetch,
    });
    return value.voices.map(voice => ({
      id: voice.id,
      name: voice.name,
      capabilities: voice.capabilities ?? [],
      commercialUse: voice.commercial_use ?? 'unspecified',
    }));
  };

  // Required ProviderV4 methods that are not supported
  provider.languageModel = (modelId: string) => {
    throw new NoSuchModelError({
      modelId,
      modelType: 'languageModel',
      message: 'Aniwaffle does not provide language models',
    });
  };

  provider.embeddingModel = (modelId: string) => {
    throw new NoSuchModelError({
      modelId,
      modelType: 'embeddingModel',
      message: 'Aniwaffle does not provide embedding models',
    });
  };

  provider.imageModel = (modelId: string) => {
    throw new NoSuchModelError({
      modelId,
      modelType: 'imageModel',
      message: 'Aniwaffle does not provide image models',
    });
  };

  return provider;
}

/** Default Aniwaffle provider instance. */
export const aniwaffle = createAniwaffle();
