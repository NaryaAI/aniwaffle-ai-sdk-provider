import type { FetchFunction, Resolvable } from '@ai-sdk/provider-utils';

export type AniwaffleConfig = {
  provider: string;
  // A string, not a function, so that it survives workflow serialization.
  baseURL: string;
  headers?: Resolvable<Record<string, string | undefined>>;
  fetch?: FetchFunction;
};
