import type { AniwaffleModelIds } from './aniwaffle-model-catalog';

/** https://aniwaffle.com/docs/models */
export type AniwaffleSpeechModelId =
  | AniwaffleModelIds['speech']
  | (string & {});

/** A voice ID from `listVoices()` or https://aniwaffle.com/docs/api-voices */
export type AniwaffleSpeechVoiceId = string;
