import {
  lazySchema,
  zodSchema,
  type InferSchema,
} from '@ai-sdk/provider-utils';
import { z } from 'zod/v4';

// https://aniwaffle.com/docs/api-tts
export const aniwaffleSpeechModelOptionsSchema = lazySchema(() =>
  zodSchema(
    z.object({
      /**
       * Give the request priority, for live conversations. Streams always have it.
       */
      realtime: z.boolean().optional(),

      /**
       * Your identifier for this utterance.
       */
      contextId: z.string().max(200).optional(),

      /**
       * Your identifier for the conversation or session.
       */
      partnerSessionId: z.string().min(1).max(200).optional(),
    }),
  ),
);

export type AniwaffleSpeechModelOptions = InferSchema<
  typeof aniwaffleSpeechModelOptionsSchema
>;
