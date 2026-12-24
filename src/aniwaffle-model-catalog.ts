import type {
  ModelEntry,
  ProviderOptionDefinition,
  ProviderOptionDefinitions,
} from '@ai-sdk/provider';
import type { AniwaffleSpeechModelOptions } from './aniwaffle-speech-model-options';

export const aniwaffleProviderOptions = {
  speech: {
    realtime: {
      description:
        'Gives the request priority, for live conversations. Streams always have priority.',
    },
    contextId: { description: 'Your identifier for this utterance.' },
    partnerSessionId: {
      description: 'Your identifier for the conversation or session.',
    },
  } satisfies Record<
    keyof AniwaffleSpeechModelOptions,
    ProviderOptionDefinition
  >,
} as const satisfies ProviderOptionDefinitions;

export const aniwaffleSpeechModelIds = [
  'waffle:0.1-flash-preview',
  'waffle:0.1-preview',
  'waffle:0.1-stereo-preview',
] as const;

const condition = 'aac and pcm output, and streams.';

const speechEntry = {
  capabilities: { speech: { instructions: false } },
  providerOptions: {
    speech: {
      realtime: { condition },
      contextId: { condition },
      partnerSessionId: { condition },
    },
  },
} as const satisfies ModelEntry;

export const aniwaffleModelCatalog: Record<string, ModelEntry> =
  Object.fromEntries(aniwaffleSpeechModelIds.map(id => [id, speechEntry]));

/** Known model IDs, derived from the declarations used to build the catalog. */
export type AniwaffleModelIds = {
  speech: (typeof aniwaffleSpeechModelIds)[number];
};
