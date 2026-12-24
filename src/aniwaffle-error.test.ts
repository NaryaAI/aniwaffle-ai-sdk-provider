import { APICallError } from '@ai-sdk/provider';
import { describe, expect, it } from 'vitest';
import { createFailedResponseHandler } from './aniwaffle-error';

async function handle(status: number, body: unknown) {
  const { value } = await createFailedResponseHandler(['secret-key'])({
    response: new Response(
      typeof body === 'string' ? body : JSON.stringify(body),
      { status },
    ),
    url: 'https://aniwaffle.com/v1/tts',
    requestBodyValues: {},
  });
  expect(value).toBeInstanceOf(APICallError);
  return value;
}

describe('createFailedResponseHandler', () => {
  it('should show the detail, code and request id', async () => {
    const error = await handle(400, {
      event: 'error',
      request_id: 'rq_1',
      code: 'invalid_voice',
      retryable: false,
      detail: 'No such voice.',
    });

    expect(error.message).toBe('No such voice. (invalid_voice, request rq_1)');
    expect(error.data).toStrictEqual({
      code: 'invalid_voice',
      detail: 'No such voice.',
      requestId: 'rq_1',
      retryable: false,
    });
  });

  it('should follow the retryable flag instead of the status', async () => {
    const final = await handle(500, { code: 'a', retryable: false });
    const busy = await handle(400, { code: 'a', retryable: true });

    expect(final.isRetryable).toBe(false);
    expect(busy.isRetryable).toBe(true);
  });

  it('should decide by status when the api does not answer', async () => {
    expect((await handle(502, '')).isRetryable).toBe(true);
    expect((await handle(404, '')).isRetryable).toBe(false);
  });

  it('should shorten a long detail', async () => {
    const error = await handle(400, { code: 'a', detail: 'x'.repeat(5000) });

    expect(error.message).toBe(`${'x'.repeat(500)} (a)`);
  });

  it('should hide the key and control characters', async () => {
    const error = await handle(400, {
      code: 'secret-key',
      detail: 'Bad\u001b[31m key\r\nsecret-key.',
      request_id: 'rq_secret-key',
    });

    expect(error.message).toBe(
      'Bad [31m key [hidden]. ([hidden], request rq_[hidden])',
    );
    expect(JSON.stringify(error)).not.toContain('secret-key');
  });

  it.each([
    [307, /does not follow redirects/],
    [404, /baseURL ends with \/v1/],
    [405, /baseURL ends with \/v1/],
  ])('should say what to check after HTTP %i', async (status, message) => {
    const error = await handle(status, '');

    expect(error.message).toMatch(message);
    expect(error.isRetryable).toBe(false);
  });

  it.each([
    ['foreign', '<html>upstream page</html>'],
    ['endless', 'x'.repeat(200_000)],
  ])('should not repeat a %s error page', async (_, body) => {
    const error = await handle(502, body);

    expect(error.message).toBe('Aniwaffle returned HTTP 502.');
    expect(error.responseBody).toBeUndefined();
  });
});
