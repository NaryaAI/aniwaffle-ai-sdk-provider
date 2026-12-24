import {
  APICallError,
  InvalidArgumentError,
  type Experimental_SpeechModelV4StreamPart as SpeechModelV4StreamPart,
  type Experimental_SpeechModelV4StreamTextPart as SpeechModelV4StreamTextPart,
  type JSONObject,
  type SharedV4AudioFormat,
  type SharedV4Warning,
} from '@ai-sdk/provider';
import {
  connectToWebSocket,
  safeParseJSON,
  type WebSocketConnection,
  type WebSocketLike,
} from '@ai-sdk/provider-utils';
import { errorMessage, parseErrorData } from './aniwaffle-error';
import { getMaxAudioBytes } from './aniwaffle-response';
import type { AniwaffleSpeechRequest } from './aniwaffle-speech-api-types';
import {
  escapeMarkup,
  findSpeech,
  takeSentences,
} from './aniwaffle-speech-text';

const MAX_TEXT_LENGTH = 20_000; // for the whole stream, on every plan

/** Whether another part, or the end, is already waiting in the text stream. */
async function isSettled(read: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    read.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), 0);
    }),
  ]);
  clearTimeout(timer);
  return settled;
}

/** Speaks a text stream over https://aniwaffle.com/docs/api-tts-stream */
export function createAniwaffleSpeechStream({
  url,
  token,
  secrets,
  request,
  text,
  voice,
  warnings,
  abortSignal,
  setupTimer,
  includeRawChunks,
}: {
  url: URL;
  token: string;
  /** Kept out of error messages, like the token. */
  secrets: string[];
  request: AniwaffleSpeechRequest;
  text: ReadableStream<SpeechModelV4StreamTextPart>;
  voice: string;
  warnings: SharedV4Warning[];
  abortSignal: AbortSignal;
  /** Aborts the signal unless the socket opens in time. */
  setupTimer: ReturnType<typeof setTimeout>;
  includeRawChunks: boolean | undefined;
}): ReadableStream<SpeechModelV4StreamPart> {
  const reader = text.getReader();
  let connection: WebSocketConnection | undefined;
  let deadline = setupTimer;
  let finished = false;

  /** Returns false when the stream had already ended. */
  const end = (closeCode?: number): boolean => {
    if (finished) return false;
    finished = true;
    clearTimeout(deadline);
    void reader.cancel().catch(() => {});
    connection?.close(closeCode);
    return true;
  };

  return new ReadableStream<SpeechModelV4StreamPart>({
    start(controller) {
      const fail = (error: unknown) => {
        if (end()) controller.error(error);
      };
      const failCall = (
        message: string,
        isRetryable: boolean,
        data?: unknown,
      ) =>
        fail(
          new APICallError({
            message,
            url: String(url), // without the token
            requestBodyValues: request,
            isRetryable,
            data,
          }),
        );

      let usage: JSONObject | undefined;
      let audioLength = 0;
      const maxAudioLength = (getMaxAudioBytes(request.output_format) * 4) / 3; // as base64

      // While text is still being written, a pause can take any time. Once all
      // of it is sent, Aniwaffle has to keep answering.
      let isTextSent = false;
      const expectAnswer = () => {
        clearTimeout(deadline);
        deadline = setTimeout(
          () => failCall('Aniwaffle sent nothing for 60 seconds.', true),
          60_000,
        );
      };

      const sendText = async (socket: WebSocketLike) => {
        const send = (event: Record<string, unknown>) =>
          socket.send(JSON.stringify(event));
        let sentLength = 0;
        const prepare = (words: string) => {
          const spoken = escapeMarkup(words); // what Aniwaffle counts
          if (sentLength + spoken.length > MAX_TEXT_LENGTH) {
            throw new InvalidArgumentError({
              argument: 'text',
              message: `Aniwaffle speaks up to ${MAX_TEXT_LENGTH} characters per stream. Start another stream for more text.`,
            });
          }
          return spoken;
        };
        const speak = (words: string) => {
          const spoken = prepare(words);
          sentLength += spoken.length;
          if (spoken) send({ event: 'text', text: spoken });
        };

        send({ event: 'start', request });

        let waiting = '';
        let spoke = false;
        let read = reader.read();
        for (;;) {
          const { done, value } = await read;
          if (finished) return;
          if (done) break;
          if (value.voice != null && value.voice !== voice) {
            throw new InvalidArgumentError({
              argument: 'text',
              message: `Aniwaffle speaks one voice per stream ("${voice}"), but a text part asks for "${value.voice}".`,
            });
          }
          waiting += value.text;
          // Fails now instead of collecting text that can never be sent.
          if (sentLength + waiting.length > MAX_TEXT_LENGTH) prepare(waiting);
          read = reader.read();
          // Text that is already complete is spoken in one piece, which sounds
          // more natural than separate sentences.
          if (await isSettled(read)) continue;
          if (finished) return;

          const { ready, rest } = takeSentences(waiting);
          if (ready) {
            speak(ready);
            send({ event: 'flush' });
            spoke = true;
            waiting = rest;
          }
        }

        // A last bit without words, such as a line break, would fail the stream.
        if (!spoke || findSpeech(waiting) !== -1) speak(waiting);
        isTextSent = true;
        expectAnswer();
        send({ event: 'stop' });
      };

      const connectUrl = new URL(url);
      connectUrl.searchParams.set('token', token);

      connection = connectToWebSocket({
        url: connectUrl,
        abortSignal,
        onAbort: fail,
        onOpen: socket => {
          if (finished) return;
          clearTimeout(deadline);
          controller.enqueue({ type: 'stream-start', warnings });
          sendText(socket).catch(fail);
        },
        onMessageText: async message => {
          if (finished) return;
          if (isTextSent) expectAnswer();
          const parsed = await safeParseJSON({ text: message });
          if (finished) return;
          const event = (parsed.success ? parsed.value : undefined) as
            | Record<string, any>
            | null
            | undefined;
          if (typeof event?.event !== 'string') {
            failCall('Aniwaffle sent a message that cannot be read.', false);
            return;
          }
          // An error arrives as the error of the stream, without secrets.
          if (includeRawChunks && event.event !== 'error') {
            controller.enqueue({ type: 'raw', rawValue: event });
          }

          switch (event.event) {
            case 'audio':
              if (
                typeof event.audio !== 'string' ||
                typeof event.format !== 'string'
              ) {
                failCall('Aniwaffle sent audio that cannot be read.', false);
                break;
              }
              audioLength += event.audio.length;
              if (audioLength > maxAudioLength) {
                failCall('Aniwaffle sent more audio than expected.', false);
                break;
              }
              controller.enqueue({
                type: 'audio',
                audio: event.audio,
                audioFormat: toAudioFormat(event.format),
                // The AI SDK's audio format has no place for the channel count.
                ...(event.channels > 1 && {
                  providerMetadata: { aniwaffle: { channels: event.channels } },
                }),
              });
              break;

            case 'usage':
              usage = event.usage;
              break;

            case 'error': {
              const data = await parseErrorData(event, [token, ...secrets]);
              failCall(
                data ? errorMessage(data) : 'The Aniwaffle stream failed.',
                data?.retryable ?? false,
                data,
              );
              break;
            }

            case 'finish':
              if (!isTextSent || audioLength === 0) {
                failCall('Aniwaffle finished without speaking it all.', false);
                break;
              }
              controller.enqueue({
                type: 'finish',
                usage: {
                  ...(typeof usage?.chars === 'number' && {
                    inputCharacters: usage.chars,
                  }),
                  ...(usage && { raw: usage }),
                },
                providerMetadata: {
                  aniwaffle: {
                    ...(typeof event.request_id === 'string' && {
                      requestId: event.request_id,
                    }),
                    ...(typeof usage?.audio_ms === 'number' && {
                      audioDurationMs: usage.audio_ms,
                    }),
                    ...(typeof event.cost?.amount === 'number' && {
                      costUsd: event.cost.amount,
                    }),
                  },
                },
              });
              if (end(1000)) controller.close();
              break;
          }
        },
        onProcessingError: fail,
        onSocketError: () =>
          failCall('Lost the connection to the Aniwaffle stream.', true),
        onClose: ({ code }) =>
          failCall(
            `The Aniwaffle stream closed before it finished${code ? ` (code ${code})` : ''}.`,
            true,
          ),
      });
      // The signal can fire, or the constructor throw, before this assignment.
      if (finished) connection.close();
    },
    cancel() {
      end();
    },
  });
}

/** `pcm_24000` or `aac_44100_128` as the AI SDK writes it. */
function toAudioFormat(format: string): SharedV4AudioFormat {
  const [codec, rate] = format.split('_');
  return { type: `audio/${codec}`, rate: Number(rate) };
}
