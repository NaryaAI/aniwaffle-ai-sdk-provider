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
const MAX_DETAIL_LENGTH = 500;
const GONE_HINT =
  ' This line may already have been charged. To order it again, make a new call, with a new Idempotency-Key if you set one.';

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

/** The key or token in request headers, to keep out of error messages. */
export function getSecrets(
  headers: Record<string, string | undefined>,
): string[] {
  const secret = headers.authorization?.replace(/^Bearer /i, '');
  return secret ? [secret] : [];
}

/** Reads an Aniwaffle error body or stream event, without the secrets. */
export async function parseErrorData(
  value: unknown,
  secrets: string[],
): Promise<AniwaffleErrorData | undefined> {
  const parsed = await safeValidateTypes({
    value,
    schema: aniwaffleErrorDataSchema,
  });
  if (!parsed.success) return undefined;

  const clean = (text: string, maxLength: number) => {
    for (const secret of secrets) text = text.replaceAll(secret, '[hidden]');
    return text.replace(/\p{Cc}+/gu, ' ').slice(0, maxLength);
  };
  const { code, detail, request_id, retryable } = parsed.value;
  return {
    code: clean(code, 100),
    ...(detail && { detail: clean(detail, MAX_DETAIL_LENGTH) }),
    ...(request_id && { requestId: clean(request_id, 100) }),
    ...(retryable != null && { retryable }),
  };
}

export function errorMessage(data: AniwaffleErrorData): string {
  const reference = [data.code, data.requestId && `request ${data.requestId}`]
    .filter(Boolean)
    .join(', ');
  return `${data.detail ?? 'Aniwaffle could not complete the request.'} (${reference})`;
}

function statusMessage(status: number): string {
  const hint =
    status >= 300 && status < 400
      ? ' This is a redirect, and the provider does not follow redirects. Check baseURL.'
      : status === 404 || status === 405
        ? ' Check that baseURL ends with /v1.'
        : '';
  return `Aniwaffle returned HTTP ${status}.${hint}`;
}

export const createFailedResponseHandler =
  (secrets: string[]): ResponseHandler<APICallError> =>
  async ({ response, url, requestBodyValues }) => {
    let data: AniwaffleErrorData | undefined;
    try {
      const bytes = await readResponseWithSizeLimit({
        response,
        url,
        maxBytes: MAX_ERROR_BYTES,
      });
      const body = await safeParseJSON({
        text: new TextDecoder().decode(bytes),
      });
      if (body.success) data = await parseErrorData(body.value, secrets);
    } catch {
      // Too large or cut off: the status still says what happened.
    }

    const isGone = response.status === 410; // the result of a repeated request
    const responseHeaders = extractResponseHeaders(response);
    return {
      responseHeaders,
      value: new APICallError({
        message:
          (data ? errorMessage(data) : statusMessage(response.status)) +
          (isGone ? GONE_HINT : ''),
        url,
        requestBodyValues,
        statusCode: response.status,
        responseHeaders,
        data,
        // Without an answer from the API, the AI SDK decides by status.
        ...(!isGone &&
          data?.retryable != null && { isRetryable: data.retryable }),
      }),
    };
  };
