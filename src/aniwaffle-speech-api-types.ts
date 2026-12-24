export type AniwaffleNativeFormat =
  | 'pcm_24000'
  | 'pcm_44100'
  | 'pcm_48000'
  | 'aac_44100_128';

/** The settings `POST /v1/tts` and the stream's `start` event share. */
export type AniwaffleSpeechRequest = {
  model: string;
  voice_id: string;
  output_format: AniwaffleNativeFormat;
  realtime?: boolean;
  context_id?: string;
  partner_session_id?: string;
};

/**
 * Request body for `POST /v1/tts`.
 *
 * https://aniwaffle.com/docs/api-tts
 */
export type AniwaffleSpeechAPITypes = AniwaffleSpeechRequest & {
  text: string;
};

/**
 * Request body for `POST /v1/audio/speech`, the only endpoint that encodes MP3
 * and WAV. It has no fields for Aniwaffle's own options.
 *
 * https://aniwaffle.com/docs/openai-compatible
 */
export type AniwaffleCompatibleSpeechAPITypes = {
  model: string;
  voice: string;
  input: string;
  response_format: 'mp3' | 'wav';
};
