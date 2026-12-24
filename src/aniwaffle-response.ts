import { APICallError } from '@ai-sdk/provider';
import {
  cancelResponseBody,
  DownloadError,
  extractResponseHeaders,
  readResponseWithSizeLimit,
  safeParseJSON,
  type FlexibleSchema,
  type ResponseHandler,
} from '@ai-sdk/provider-utils';

const MIB = 1024 * 1024;

type Context = Parameters<ResponseHandler<unknown>>[0];

/** Enough for 20,000 characters, the most Aniwaffle speaks in one request. */
export function getMaxAudioBytes(format: string): number {
  return /^(wav|pcm)/.test(format) ? 1024 * MIB : 200 * MIB;
}

function unusableAnswer(
  { response, url, requestBodyValues }: Context,
  message: string,
) {
  return new APICallError({
    message,
    url,
    requestBodyValues,
    statusCode: response.status,
    responseHeaders: extractResponseHeaders(response),
  });
}

async function readBody(context: Context, maxBytes: number) {
  const { response, url } = context;
  try {
    return await readResponseWithSizeLimit({ response, url, maxBytes });
  } catch (error) {
    if (!DownloadError.isInstance(error)) throw error;
    throw unusableAnswer(
      context,
      `The answer from Aniwaffle is larger than ${maxBytes / MIB} MiB.`,
    );
  }
}

export const createAudioResponseHandler =
  (maxBytes: number): ResponseHandler<Uint8Array> =>
  async context => {
    const { response } = context;
    const type = response.headers.get('content-type');
    if (type && !/^audio\//i.test(type)) {
      await cancelResponseBody(response);
      throw unusableAnswer(
        context,
        'The answer is not audio. Check that baseURL is an Aniwaffle address.',
      );
    }
    const value = await readBody(context, maxBytes);
    if (value.length === 0) {
      throw unusableAnswer(context, 'Aniwaffle returned no audio.');
    }
    return { value, responseHeaders: extractResponseHeaders(response) };
  };

/** Unlike the AI SDK's handler, this has a limit and never shows the body. */
export const createJsonResponseHandler =
  <T>(schema: FlexibleSchema<T>, maxBytes: number): ResponseHandler<T> =>
  async context => {
    const bytes = await readBody(context, maxBytes);
    const parsed = await safeParseJSON({
      text: new TextDecoder().decode(bytes),
      schema,
    });
    if (!parsed.success) {
      throw unusableAnswer(
        context,
        'The answer is not what Aniwaffle sends. Check that baseURL is an Aniwaffle address.',
      );
    }
    return {
      value: parsed.value,
      responseHeaders: extractResponseHeaders(context.response),
    };
  };
