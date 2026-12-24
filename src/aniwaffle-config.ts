import {
  InvalidArgumentError,
  LoadAPIKeyError,
  type SharedV4Headers,
} from '@ai-sdk/provider';
import {
  loadApiKey,
  normalizeHeaders,
  resolve,
  type FetchFunction,
  type Resolvable,
} from '@ai-sdk/provider-utils';
import { VERSION } from './version';

export type AniwaffleConfig = {
  provider: string;
  baseURL: string;
  /**
   * Set only when the key or headers were passed in code. Without it, the key
   * comes from the environment. A function, so that a logged model never shows
   * the key.
   */
  headers?: (() => Promise<SharedV4Headers>) | undefined;
  fetch?: FetchFunction | undefined;
};

const ANIWAFFLE_ORIGINS = ['https://aniwaffle.com', 'https://jp.aniwaffle.com'];
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Checks the address and says whether it is one of Aniwaffle's own. */
function isAniwaffleAddress(baseURL: string): boolean {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new InvalidArgumentError({
      argument: 'baseURL',
      message:
        'baseURL is not a valid URL. Example: https://jp.aniwaffle.com/v1',
    });
  }
  const isLocal = LOCAL_HOSTS.includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new InvalidArgumentError({
      argument: 'baseURL',
      message: 'baseURL must start with https://, except on localhost.',
    });
  }
  if (url.username || url.password || /[?#]/.test(baseURL)) {
    throw new InvalidArgumentError({
      argument: 'baseURL',
      message:
        'baseURL must not contain a user name, a password, a query or a fragment. Pass a key as `apiKey`.',
    });
  }
  return ANIWAFFLE_ORIGINS.includes(url.origin);
}

/** Reads the key at call time, so creating a provider never needs one. */
export function createRequestHeaders({
  baseURL,
  apiKey,
  headers,
}: {
  baseURL: string;
  apiKey?: Resolvable<string> | undefined;
  headers?: Record<string, string | undefined> | undefined;
}): () => Promise<SharedV4Headers> {
  const isAniwaffle = isAniwaffleAddress(baseURL); // before a model keeps it
  return async () => {
    const passedKey = await resolve(apiKey);
    if (!isAniwaffle && passedKey == null) {
      throw new LoadAPIKeyError({
        message:
          'ANIWAFFLE_API_KEY is only sent to aniwaffle.com and jp.aniwaffle.com. Pass apiKey together with another baseURL.',
      });
    }
    const key = loadApiKey({
      apiKey: passedKey,
      environmentVariableName: 'ANIWAFFLE_API_KEY',
      description: 'Aniwaffle',
    });
    // Checked here because `fetch` quotes a header value it refuses.
    if (!/^[\x21-\x7e]+$/.test(key)) {
      throw new LoadAPIKeyError({
        message:
          'The Aniwaffle API key is empty, or it contains a space, a line break or another character that a key cannot have. Copy it again from https://aniwaffle.com/app/keys',
      });
    }
    const isBrowser = typeof document !== 'undefined';
    return {
      authorization: `Bearer ${key}`,
      ...(isAniwaffle &&
        !isBrowser && { 'x-aniwaffle-client': `ai-sdk/${VERSION}` }),
      ...normalizeHeaders(headers),
    };
  };
}

/** A redirect could take the text and the headers to another host. */
export function withoutRedirects(
  fetch: FetchFunction | undefined,
): FetchFunction {
  return (input, init) =>
    (fetch ?? globalThis.fetch)(input, { ...init, redirect: 'manual' });
}
