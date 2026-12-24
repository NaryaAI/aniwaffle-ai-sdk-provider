import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequestHeaders, withoutRedirects } from './aniwaffle-config';

vi.mock('./version', () => ({
  VERSION: '0.0.0-test',
}));

beforeEach(() => {
  vi.stubEnv('ANIWAFFLE_API_KEY', 'env-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('createRequestHeaders', () => {
  it.each(['https://aniwaffle.com/v1', 'https://jp.aniwaffle.com/v1'])(
    'should send the environment key and the client name to %s',
    async baseURL => {
      expect(await createRequestHeaders({ baseURL })()).toStrictEqual({
        authorization: 'Bearer env-key',
        'x-aniwaffle-client': 'ai-sdk/0.0.0-test',
      });
    },
  );

  it.each([
    'https://proxy.example/v1',
    'https://aniwaffle.com.example/v1',
    'https://aniwaffle.com:8443/v1',
    'http://localhost:8080/v1',
  ])('should keep the environment key from %s', async baseURL => {
    await expect(createRequestHeaders({ baseURL })()).rejects.toThrow(
      /Pass apiKey together with another baseURL/,
    );
  });

  it.each([
    'https://proxy.example/v1',
    'http://localhost:8080/v1',
    'http://127.0.0.1:8080/v1',
    'http://[::1]:8080/v1',
  ])('should send only the passed key to %s', async baseURL => {
    expect(
      await createRequestHeaders({ baseURL, apiKey: 'own-key' })(),
    ).toStrictEqual({ authorization: 'Bearer own-key' });
  });

  it.each([
    ['http://aniwaffle.com/v1', /must start with https/],
    ['http://proxy.example/v1', /must start with https/],
    ['ftp://localhost/v1', /must start with https/],
    ['aniwaffle.com/v1', /not a valid URL/],
    ['https://aniwaffle.com@proxy.example/v1', /must not contain a user name/],
    ['https://me:secret@proxy.example/v1', /must not contain a user name/],
    ['https://aniwaffle.com/v1?token=secret', /must not contain a user name/],
    ['https://aniwaffle.com/v1#secret', /must not contain a user name/],
  ])('should refuse %s at once', (baseURL, message) => {
    const create = () => createRequestHeaders({ baseURL, apiKey: 'own-key' });
    expect(create).toThrow(message);
    expect(create).not.toThrow(/secret/);
  });

  it.each(['', () => '', async () => ''])(
    'should not use the environment key in place of an empty one',
    async apiKey => {
      await expect(
        createRequestHeaders({ baseURL: 'https://aniwaffle.com/v1', apiKey })(),
      ).rejects.toThrow(/^The Aniwaffle API key is empty, or/);
    },
  );

  it.each([
    ' secret',
    'secret\n',
    'my secret',
    'sécret',
    '秘密secret',
    '\u0000secret',
  ])('should refuse the key %j without showing it', async apiKey => {
    const error = await createRequestHeaders({
      baseURL: 'https://aniwaffle.com/v1',
      apiKey,
    })().catch(error => error);

    expect(error.message).toMatch(/^The Aniwaffle API key is empty, or/);
    expect(error.message).not.toMatch(/s.cret/);
  });

  it('should prefer the headers of the user, in any case', async () => {
    const headers = await createRequestHeaders({
      baseURL: 'https://aniwaffle.com/v1',
      headers: { 'X-Aniwaffle-CLIENT': 'my-app/1.0' },
    })();

    expect(headers['x-aniwaffle-client']).toBe('my-app/1.0');
  });

  it('should not send the client name from a browser', async () => {
    vi.stubGlobal('document', {});

    expect(
      await createRequestHeaders({ baseURL: 'https://aniwaffle.com/v1' })(),
    ).toStrictEqual({ authorization: 'Bearer env-key' });
  });
});

describe('withoutRedirects', () => {
  it('should not let fetch follow a redirect', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response());

    await withoutRedirects(fetch)('https://aniwaffle.com/v1', {
      method: 'POST',
    });

    expect(fetch).toHaveBeenCalledWith('https://aniwaffle.com/v1', {
      method: 'POST',
      redirect: 'manual',
    });
  });
});
