import { APICallError } from '@ai-sdk/provider';
import {
  extractResponseHeaders,
  lazySchema,
  readResponseWithSizeLimit,
  safeParseJSON,
  safeValidateTypes,
  zodSchema,
  type ResponseHandler,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';

const MAX_ERROR_BYTES = 64 * 1024;
const MAX_DETAIL_LENGTH = 1000;

// https://aniwaffle.com/docs/errors
export const aniwaffleErrorDataSchema = lazySchema(() =>
  zodSchema(
    z.object({
      code: z.string(),
      detail: z.string().nullish(),
      request_id: z.string().nullish(),
      retryable: z.boolean().nullish(),
    }),
  ),
);

/** The `data` of an `APICallError`. Codes: https://aniwaffle.com/docs/errors */
export type AniwaffleErrorData = {
  code: string;
  detail?: string;
  requestId?: string;
  retryable?: boolean;
};

/** Reads an Aniwaffle error body or stream event. */
export async function parseErrorData(
  value: unknown,
): Promise<AniwaffleErrorData | undefined> {
  const parsed = await safeValidateTypes({
    value,
    schema: aniwaffleErrorDataSchema,
  });
  if (!parsed.success) return undefined;
  const { code, detail, request_id, retryable } = parsed.value;
  return {
    code: code.slice(0, 100),
    ...(detail && { detail: detail.slice(0, MAX_DETAIL_LENGTH) }),
    ...(request_id && { requestId: request_id.slice(0, 100) }),
    ...(retryable != null && { retryable }),
  };
}

export function errorMessage(data: AniwaffleErrorData): string {
  const reference = [data.code, data.requestId && `request ${data.requestId}`]
    .filter(Boolean)
    .join(', ');
  return `${data.detail ?? 'Aniwaffle could not complete the request.'} (${reference})`;
}

export const aniwaffleFailedResponseHandler: ResponseHandler<
  APICallError
> = async ({ response, url, requestBodyValues }) => {
  let data: AniwaffleErrorData | undefined;
  try {
    const bytes = await readResponseWithSizeLimit({
      response,
      url,
      maxBytes: MAX_ERROR_BYTES,
    });
    const body = await safeParseJSON({ text: new TextDecoder().decode(bytes) });
    data = body.success ? await parseErrorData(body.value) : undefined;
  } catch {
    // Too large or cut off: the status still says what happened.
  }

  const responseHeaders = extractResponseHeaders(response);
  return {
    responseHeaders,
    value: new APICallError({
      message: data
        ? errorMessage(data)
        : `Aniwaffle returned HTTP ${response.status}.`,
      url,
      requestBodyValues,
      statusCode: response.status,
      responseHeaders,
      data,
      // Without an answer from the API, the AI SDK decides by status.
      ...(data?.retryable != null && { isRetryable: data.retryable }),
    }),
  };
};
