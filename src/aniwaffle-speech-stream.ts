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
  waitForWebSocketBufferDrain,
  type WebSocketConnection,
  type WebSocketLike,
} from '@ai-sdk/provider-utils';
import type { AniwaffleSpeechRequest } from './aniwaffle-speech-api-types';
import { errorMessage, parseErrorData } from './aniwaffle-error';

const MAX_TEXT_EVENT_LENGTH = 20_000;

const SENTENCE_END =
  /(?:[。！？!?…\n]|\.(?=\s))(?:[」』）)"'”’\s]|<\/[a-z:]+>)*/giu;
const PAIRED_TAG = /\\.|<(\/?)[a-z][a-z:]*>/giu;

/**
 * Splits off the sentences that can be spoken now. Aniwaffle starts speaking
 * at a `flush`, which needs words to say and every paired tag closed.
 */
export function takeSentences(text: string): { ready: string; rest: string } {
  let end = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const candidate = match.index + match[0].length;
    const sentences = text.slice(0, candidate);
    if (!hasOpenTag(sentences) && hasSpeech(sentences)) end = candidate;
  }
  return { ready: text.slice(0, end), rest: text.slice(end) };
}

function hasOpenTag(text: string): boolean {
  let depth = 0;
  for (const match of text.matchAll(PAIRED_TAG)) {
    if (match[1] != null) depth += match[1] === '/' ? -1 : 1;
  }
  return depth > 0;
}

/** Whether there is a word or a sound tag, not only spaces and punctuation. */
function hasSpeech(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.replace(/<\/?[a-z:]+>/giu, ''));
}

/** Whether another part, or the end, is already waiting in the text stream. */
function isSettled(read: Promise<unknown>): Promise<boolean> {
  return Promise.race([
    read.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), 0)),
  ]);
}

/** Speaks a text stream over https://aniwaffle.com/docs/api-tts-stream */
export function createAniwaffleSpeechStream({
  url,
  token,
  request,
  text,
  voice,
  warnings,
  abortSignal,
  includeRawChunks,
}: {
  url: URL;
  token: string;
  request: AniwaffleSpeechRequest;
  text: ReadableStream<SpeechModelV4StreamTextPart>;
  voice: string;
  warnings: SharedV4Warning[];
  abortSignal: AbortSignal | undefined;
  includeRawChunks: boolean | undefined;
}): ReadableStream<SpeechModelV4StreamPart> {
  const reader = text.getReader();
  let connection: WebSocketConnection | undefined;
  let finished = false;

  /** Returns false when the stream had already ended. */
  const end = (closeCode?: number): boolean => {
    if (finished) return false;
    finished = true;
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

      const sendText = async (socket: WebSocketLike) => {
        const send = async (event: Record<string, unknown>) => {
          if (finished) return;
          socket.send(JSON.stringify(event));
          await waitForWebSocketBufferDrain(socket, { abortSignal });
        };
        const speak = async (words: string) => {
          for (let i = 0; i < words.length; i += MAX_TEXT_EVENT_LENGTH) {
            await send({
              event: 'text',
              text: words.slice(i, i + MAX_TEXT_EVENT_LENGTH),
            });
          }
        };

        await send({ event: 'start', request });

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
          read = reader.read();
          // Text that is already complete is spoken in one piece, which sounds
          // more natural than separate sentences.
          if (await isSettled(read)) continue;

          const { ready, rest } = takeSentences(waiting);
          if (ready) {
            await speak(ready);
            await send({ event: 'flush' });
            spoke = true;
            waiting = rest;
          }
        }

        // A last bit without words, such as a line break, would fail the stream.
        if (!spoke || hasSpeech(waiting)) await speak(waiting);
        await send({ event: 'stop' });
      };

      const connectUrl = new URL(url);
      connectUrl.searchParams.set('token', token);

      connection = connectToWebSocket({
        url: connectUrl,
        abortSignal,
        onAbort: fail,
        onOpen: socket => {
          controller.enqueue({ type: 'stream-start', warnings });
          sendText(socket).catch(fail);
        },
        onMessageText: async message => {
          if (finished) return;
          const parsed = await safeParseJSON({ text: message });
          if (finished || !parsed.success) return;
          const event = parsed.value as Record<string, any>;
          if (includeRawChunks) {
            controller.enqueue({ type: 'raw', rawValue: event });
          }

          switch (event.event) {
            case 'audio':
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
              const data = await parseErrorData(event);
              failCall(
                data ? errorMessage(data) : 'The Aniwaffle stream failed.',
                data?.retryable ?? false,
                data,
              );
              break;
            }

            case 'finish':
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
                    requestId: event.request_id,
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
