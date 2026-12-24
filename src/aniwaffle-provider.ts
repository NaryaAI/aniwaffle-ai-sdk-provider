import {
  NoSuchModelError,
  type Experimental_StreamingSpeechModelV4 as StreamingSpeechModelV4,
  type ExtensibleProviderOptions,
  type ProviderV4,
  type WithProviderOptions,
} from '@ai-sdk/provider';
import {
  getFromApi,
  lazySchema,
  withoutTrailingSlash,
  withUserAgentSuffix,
  zodSchema,
  type FetchFunction,
  type Resolvable,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';
import { createRequestHeaders, withoutRedirects } from './aniwaffle-config';
import { createFailedResponseHandler, getSecrets } from './aniwaffle-error';
import { createJsonResponseHandler } from './aniwaffle-response';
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

  /** Lists the voices your workspace can use with Aniwaffle's models. */
  listVoices(options?: {
    abortSignal?: AbortSignal | undefined;
  }): Promise<AniwaffleVoice[]>;
}

export interface AniwaffleProviderSettings {
  /**
   * API key for authenticating requests. May be a string, promise, or a
   * synchronous/asynchronous callback called before each request.
   * Defaults to the `ANIWAFFLE_API_KEY` environment variable.
   */
  apiKey?: Resolvable<string> | undefined;

  /**
   * Defaults to `https://aniwaffle.com/v1`. For Japan, use `https://jp.aniwaffle.com/v1`.
   * Any other address needs `apiKey` as well.
   */
  baseURL?: string | undefined;

  /** Custom headers for the HTTP requests. The WebSocket does not send them. */
  headers?: Record<string, string> | undefined;

  /** Custom fetch implementation. Streamed audio uses the global `WebSocket` instead. */
  fetch?: FetchFunction | undefined;
}

const MAX_VOICE_LIST_BYTES = 4 * 1024 * 1024;

/** What Aniwaffle's models produce. Voices of other suppliers lack one. */
const REQUIRED_FORMATS = ['pcm_24000', 'pcm_48000'];

const voicesSchema = lazySchema(() =>
  zodSchema(
    z.object({
      voices: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          capabilities: z.array(z.string()).nullish(),
          commercial_use: z.string().nullish(),
          output_formats: z.array(z.string()).nullish(),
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

  const { apiKey, headers, fetch } = options;
  const getHeaders = createRequestHeaders({ baseURL, apiKey, headers });
  const isSetInCode = apiKey != null || headers != null;

  const createSpeechModel = (modelId: AniwaffleSpeechModelId) =>
    new AniwaffleSpeechModel(modelId, {
      provider: 'aniwaffle.speech',
      baseURL,
      headers: isSetInCode ? getHeaders : undefined,
      fetch,
    });

  const provider = function (modelId: AniwaffleSpeechModelId) {
    return { speech: createSpeechModel(modelId) };
  };

  provider.specificationVersion = 'v4' as const;
  provider.speech = createSpeechModel;
  provider.speechModel = createSpeechModel;

  provider.listVoices = async ({
    abortSignal,
  }: { abortSignal?: AbortSignal | undefined } = {}): Promise<
    AniwaffleVoice[]
  > => {
    const requestHeaders = withUserAgentSuffix(
      await getHeaders(),
      `aniwaffle-ai-sdk-provider/${VERSION}`,
    );
    const { value } = await getFromApi({
      url: `${baseURL}/voices`,
      headers: requestHeaders,
      failedResponseHandler: createFailedResponseHandler(
        getSecrets(requestHeaders),
      ),
      successfulResponseHandler: createJsonResponseHandler(
        voicesSchema,
        MAX_VOICE_LIST_BYTES,
      ),
      abortSignal,
      fetch: withoutRedirects(fetch),
      validateUrl: false,
    });
    return value.voices
      .filter(
        ({ output_formats: formats }) =>
          formats == null ||
          REQUIRED_FORMATS.every(format => formats.includes(format)),
      )
      .map(voice => ({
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
