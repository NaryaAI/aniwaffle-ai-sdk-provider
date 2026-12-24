import { APICallError } from '@ai-sdk/provider';
import { experimental_streamSpeech as streamSpeech } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAniwaffle } from './aniwaffle-provider';
import { takeSentences } from './aniwaffle-speech-stream';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Plays the server: `reply` gets every client event and can answer. */
class FakeSocket {
  static last: FakeSocket;
  static reply: (event: any, socket: FakeSocket) => void;
  readyState = 1;
  sent: any[] = [];
  url: string;
  closed = false;
  onopen: any;
  onmessage: any;
  onerror: any;
  onclose: any;
  constructor(url: URL) {
    this.url = String(url);
    FakeSocket.last = this;
    setTimeout(() => this.onopen?.({}));
  }
  send(data: string) {
    const event = JSON.parse(data);
    this.sent.push(event);
    FakeSocket.reply(event, this);
  }
  emit(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  close() {
    this.closed = true;
  }
}

const speakAndFinish = (event: any, socket: FakeSocket) => {
  if (event.event === 'flush' || event.event === 'stop') {
    socket.emit({ event: 'audio', seq: 1, format: 'pcm_24000', audio: 'AQID' });
  }
  if (event.event === 'stop') {
    socket.emit({ event: 'usage', usage: { chars: 5, audio_ms: 1520 } });
    socket.emit({
      event: 'finish',
      request_id: 'rq_1',
      cost: { amount: 0.001, currency: 'USD' },
    });
  }
};

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.reply = speakAndFinish;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const model = createAniwaffle({
  apiKey: 'test-key',
  fetch: async () => Response.json({ token: 'short-lived' }, { status: 201 }),
}).speech('waffle:0.1-flash-preview');

const sentText = () =>
  FakeSocket.last.sent.map(event => event.text ?? event.event);

async function* slowly(...parts: string[]) {
  for (const part of parts) {
    yield part;
    await sleep(5);
  }
}

describe('AniwaffleSpeechModel.doStream', () => {
  it('should speak complete text in one piece and report usage', async () => {
    const result = streamSpeech({ model, text: 'おはよう。元気？' });
    const audio = await Array.fromAsync(result.audioStream);

    expect([...audio[0]!]).toStrictEqual([1, 2, 3]);
    expect(FakeSocket.last.sent).toStrictEqual([
      {
        event: 'start',
        request: {
          model: 'waffle:0.1-flash-preview',
          voice_id: 'builtin_voice_068',
          output_format: 'pcm_24000',
        },
      },
      { event: 'text', text: 'おはよう。元気？' },
      { event: 'stop' },
    ]);
    expect(FakeSocket.last.url).toBe(
      'wss://aniwaffle.com/v1/tts/stream?token=short-lived',
    );
    expect((await result.usage).inputCharacters).toBe(5);
    expect((await result.providerMetadata).aniwaffle).toStrictEqual({
      requestId: 'rq_1',
      audioDurationMs: 1520,
      costUsd: 0.001,
    });
  });

  it('should speak each sentence of a slow text stream as soon as it is complete', async () => {
    const { audioStream } = streamSpeech({
      model,
      text: slowly('<happy>やっ', 'た！', '</happy>', '次は', '何？', '\n'),
    });
    await Array.fromAsync(audioStream);
    expect(sentText()).toStrictEqual([
      'start',
      '<happy>やった！</happy>',
      'flush',
      '次は何？',
      'flush',
      'stop', // the line break has no words, and alone it would be refused
    ]);
  });

  it('should find sentence ends', () => {
    const cases: [string, string][] = [
      ['おはよう。元', 'おはよう。'],
      ['「行くよ！」と', '「行くよ！」'],
      ['It costs 3.', ''],
      ['It costs 3.5 now. Ok', 'It costs 3.5 now. '],
      ['<sad>Oh. ', ''],
      ['<sad>Oh.</sad> [sighing', ''],
      ['<sad>Oh!</sad> [sighing', '<sad>Oh!</sad> '],
      ['Press \\<b> now! Then', 'Press \\<b> now! '],
      ['…', ''],
      ['[laughing]\n', '[laughing]\n'],
    ];
    for (const [text, ready] of cases) {
      expect(takeSentences(text)).toStrictEqual({
        ready,
        rest: text.slice(ready.length),
      });
    }
  });

  it('should show the reason the API gives', async () => {
    FakeSocket.reply = (event, socket) => {
      if (event.event !== 'stop') return;
      socket.emit({
        event: 'error',
        request_id: 'rq_2',
        code: 'invalid_voice',
        retryable: false,
        detail: 'No such voice.',
      });
    };
    const { audioStream } = streamSpeech({
      model,
      text: 'Hi',
      voice: 'nobody',
    });
    const error = await Array.fromAsync(audioStream).catch(error => error);
    expect(APICallError.isInstance(error)).toBe(true);
    expect(error.message).toBe('No such voice. (invalid_voice, request rq_2)');
    expect(error.isRetryable).toBe(false);
    expect(JSON.stringify(error)).not.toContain('short-lived');
    expect(FakeSocket.last.closed).toBe(true);
  });

  it('should fail when the connection closes early', async () => {
    FakeSocket.reply = (event, socket) => {
      if (event.event === 'stop') socket.onclose({ code: 1006 });
    };
    const { audioStream } = streamSpeech({ model, text: 'Hi' });
    await expect(Array.fromAsync(audioStream)).rejects.toThrow(
      /closed before it finished \(code 1006\)/,
    );
  });

  it('should stop the connection and the text source on abort and on cancel', async () => {
    for (const how of ['abort', 'cancel'] as const) {
      let released = false;
      const abort = new AbortController();
      const { audioStream } = streamSpeech({
        model,
        text: (async function* () {
          try {
            yield 'Hello there! ';
            for (;;) {
              await sleep(5);
              yield 'more ';
            }
          } finally {
            released = true;
          }
        })(),
        abortSignal: abort.signal,
      });
      const reader = audioStream.getReader();
      await reader.read();
      if (how === 'cancel') {
        await reader.cancel();
      } else {
        abort.abort();
        await expect(reader.read()).rejects.toMatchObject({
          name: 'AbortError',
        });
      }
      await sleep(30);
      expect(FakeSocket.last.closed, `${how} closes the socket`).toBe(true);
      expect(released, `${how} releases the text source`).toBe(true);
    }
  });

  it('should refuse a format or a second voice it cannot speak', async () => {
    const mp3 = streamSpeech({
      model,
      text: 'Hi',
      outputFormat: { type: 'audio/mpeg' },
    });
    await expect(Array.fromAsync(mp3.audioStream)).rejects.toThrow(
      /cannot stream/,
    );

    const dialogue = streamSpeech({
      model,
      text: [
        { type: 'text', text: 'Hi', voice: 'a' },
        { type: 'text', text: 'Hello', voice: 'b' },
      ],
      voice: 'a',
    });
    await expect(Array.fromAsync(dialogue.audioStream)).rejects.toThrow(
      /one voice per stream/,
    );
  });
});
