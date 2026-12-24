import { APICallError } from '@ai-sdk/provider';
import { experimental_streamSpeech as streamSpeech } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAniwaffle } from './aniwaffle-provider';

const limit = vi.hoisted(() => ({ bytes: 1_000 }));
vi.mock('./aniwaffle-response', async importOriginal => ({
  ...(await importOriginal<object>()),
  getMaxAudioBytes: () => limit.bytes,
}));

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

/** Its token request ends only when it is aborted. */
const hangingModel = () =>
  createAniwaffle({
    apiKey: 'test-key',
    fetch: (_, init) =>
      new Promise((_, reject) => {
        const { signal } = init!;
        signal!.addEventListener('abort', () => reject(signal!.reason));
      }),
  }).speech('waffle:0.1-preview');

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

  it('should speak the last words when no punctuation ends them', async () => {
    const { audioStream } = streamSpeech({
      model,
      text: slowly('One! ', 'Last ', 'words'),
    });
    await Array.fromAsync(audioStream);
    expect(sentText()).toStrictEqual([
      'start',
      'One! ',
      'flush',
      'Last words',
      'stop',
    ]);
  });

  it('should speak an escaped tag at the end', async () => {
    const { audioStream } = streamSpeech({
      model,
      text: slowly('One! ', '\\<happy>'),
    });
    await Array.fromAsync(audioStream);
    expect(sentText()).toStrictEqual([
      'start',
      'One! ',
      'flush',
      '\\<happy>',
      'stop',
    ]);
  });

  it('should speak links as their words, also when they arrive in pieces', async () => {
    const { audioStream } = streamSpeech({
      model,
      text: slowly('See [the ', 'guide!](h', 'ttp://a.b/?c) ', 'ok [1]'),
    });
    await Array.fromAsync(audioStream);
    expect(sentText()).toStrictEqual([
      'start',
      'See the guide! ok \\[1]',
      'stop',
    ]);
  });

  it('should name itself when it asks for a stream token', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ token: 'short-lived' }),
    );
    const { audioStream } = streamSpeech({
      model: createAniwaffle({ apiKey: 'test-key', fetch }).speech(
        'waffle:0.1-preview',
      ),
      text: 'Hi',
    });
    await Array.fromAsync(audioStream);

    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://aniwaffle.com/v1/tts/stream-tokens');
    expect(new Headers(init!.headers).get('x-aniwaffle-client')).toMatch(
      /^ai-sdk\/\d/,
    );
    expect(init!.redirect).toBe('manual');
  });

  it('should show the reason the API gives', async () => {
    FakeSocket.reply = (event, socket) => {
      if (event.event !== 'stop') return;
      socket.emit({
        event: 'error',
        request_id: 'rq_2',
        code: 'invalid_voice',
        retryable: false,
        detail: 'No such voice for test-key, short-lived.',
      });
    };
    const { audioStream } = streamSpeech({
      model,
      text: 'Hi',
      voice: 'nobody',
    });
    const error = await Array.fromAsync(audioStream).catch(error => error);
    expect(APICallError.isInstance(error)).toBe(true);
    expect(error.message).toBe(
      'No such voice for [hidden], [hidden]. (invalid_voice, request rq_2)',
    );
    expect(error.isRetryable).toBe(false);
    expect(JSON.stringify(error)).not.toMatch(/short-lived|test-key/);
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

  it.each([
    ['text that is not json', 'hello', /cannot be read/],
    ['null', 'null', /cannot be read/],
    ['audio without data', '{"event":"audio"}', /audio that cannot be read/],
    ['an end without audio', '{"event":"finish"}', /without speaking it all/],
  ])('should fail on %s', async (_, data, message) => {
    FakeSocket.reply = (event, socket) => {
      if (event.event === 'stop') socket.onmessage({ data });
    };
    const { audioStream } = streamSpeech({ model, text: 'Hi' });

    await expect(Array.fromAsync(audioStream)).rejects.toThrow(message);
    expect(FakeSocket.last.closed).toBe(true);
  });

  it('should ignore events it does not know', async () => {
    FakeSocket.reply = (event, socket) => {
      if (event.event === 'stop') socket.emit({ event: 'new_event' });
      speakAndFinish(event, socket);
    };
    const { audioStream } = streamSpeech({ model, text: 'Hi' });

    expect(await Array.fromAsync(audioStream)).toHaveLength(1);
  });

  it('should fail when the server finishes before the text', async () => {
    FakeSocket.reply = (event, socket) => {
      if (event.event !== 'flush') return;
      socket.emit({ event: 'audio', format: 'pcm_24000', audio: 'AQID' });
      socket.emit({ event: 'finish' });
    };
    const { audioStream } = streamSpeech({
      model,
      text: slowly('One! ', 'Two', '!'),
    });

    await expect(Array.fromAsync(audioStream)).rejects.toThrow(
      /without speaking it all/,
    );
  });

  it('should limit the audio of the whole stream', async () => {
    limit.bytes = 5; // one part has 3
    FakeSocket.reply = (event, socket) => {
      if (event.event !== 'stop') return;
      const audio = { event: 'audio', format: 'pcm_24000', audio: 'AQID' };
      socket.emit(audio);
      socket.emit(audio);
    };
    const { audioStream } = streamSpeech({ model, text: 'Hi' });
    const result = Array.fromAsync(audioStream);

    await expect(result).rejects.toThrow(/more audio than expected/);
    limit.bytes = 1_000;
  });

  it.each([
    ['more text', ['a'.repeat(20_000), 'a']],
    ['a longer text in one part', ['a'.repeat(19_996) + '[go](example.org)']],
    ['a longer text in a link', ['a'.repeat(19_996) + '[go](', 'example.org)']],
    ['more backslashes in sentences', Array(2).fill(`a${'<'.repeat(6_000)}! `)],
    ['longer links', Array(50).fill(`[](${'a'.repeat(1_000)})`)],
    ['more text with its backslashes', ['<'.repeat(10_001)]],
    ['more text in sentences', ['a'.repeat(15_000) + '! ', 'b'.repeat(5_000)]],
  ])('should refuse %s than one stream may have', async (_, parts) => {
    const { audioStream } = streamSpeech({ model, text: slowly(...parts) });

    await expect(Array.fromAsync(audioStream)).rejects.toThrow(
      /up to 20000 characters per stream/,
    );
    expect(FakeSocket.last.closed).toBe(true);
  });

  it.each([
    ['backslashes', ['<'.repeat(10_000)], /^(\\<){10000}$/],
    ['a link', ['a'.repeat(19_983) + '[go](', 'example.org)'], /^a+go$/],
  ])('should speak 20,000 characters with %s', async (_, parts, expected) => {
    const { audioStream } = streamSpeech({ model, text: slowly(...parts) });
    await Array.fromAsync(audioStream);

    expect(sentText()).toStrictEqual([
      'start',
      expect.stringMatching(expected),
      'stop',
    ]);
  });

  it('should refuse too much text without waiting for its end', async () => {
    const text = new ReadableStream({
      start: controller =>
        controller.enqueue({ type: 'text', text: 'a'.repeat(20_001) }),
    });
    const reader = (await model.doStream({ text })).stream.getReader();
    await reader.read(); // stream-start

    await expect(reader.read()).rejects.toThrow(/up to 20000 characters/);
  });

  describe('deadlines', () => {
    const textStream = (text: string, isComplete: boolean) =>
      new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'text', text });
          if (isComplete) controller.close();
        },
      });
    const read = async (stream: ReadableStream) => {
      const reader = stream.getReader();
      while (!(await reader.read()).done);
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('should fail when the token request never ends', async () => {
      const cancel = vi.fn();
      const result = hangingModel()
        .doStream({ text: new ReadableStream({ cancel }) })
        .then(null, error => error);
      await vi.advanceTimersByTimeAsync(30_000);

      expect((await result).message).toMatch(/did not open within 30 seconds/);
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('should count the token request and the socket together', async () => {
      const connect = vi.fn();
      vi.stubGlobal('WebSocket', function () {
        connect();
        return { close() {} };
      });
      const slow = createAniwaffle({
        apiKey: 'test-key',
        fetch: async () => {
          await sleep(20_000);
          return Response.json({ token: 'short-lived' });
        },
      }).speech('waffle:0.1-preview');
      const ended = vi.fn();
      slow
        .doStream({ text: textStream('Hi', true) })
        .then(({ stream }) => read(stream))
        .then(null, ended);

      await vi.advanceTimersByTimeAsync(29_000);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it('should fail when the socket never opens', async () => {
      vi.stubGlobal(
        'WebSocket',
        class extends FakeSocket {
          constructor(url: URL) {
            super(url);
            Object.defineProperty(this, 'onopen', { set() {} });
          }
        },
      );
      const { stream } = await model.doStream({ text: textStream('Hi', true) });
      const result = read(stream).catch(error => error);
      await vi.advanceTimersByTimeAsync(30_000);

      expect((await result).message).toMatch(/did not open within 30 seconds/);
      expect(FakeSocket.last.closed).toBe(true);
    });

    it('should fail when the server never answers', async () => {
      FakeSocket.reply = () => {};
      const { stream } = await model.doStream({ text: textStream('Hi', true) });
      const result = read(stream).catch(error => error);
      await vi.advanceTimersByTimeAsync(61_000);

      expect((await result)?.message).toMatch(/sent nothing for 60 seconds/);
    });

    it('should fail when the server falls silent after the text', async () => {
      FakeSocket.reply = (event, socket) => {
        if (event.event !== 'stop') return;
        const audio = { event: 'audio', format: 'pcm_24000', audio: 'AQID' };
        setTimeout(() => socket.emit(audio), 50_000);
      };
      let error: Error | undefined;
      const { stream } = await model.doStream({ text: textStream('Hi', true) });
      read(stream).catch(reason => (error = reason));

      await vi.advanceTimersByTimeAsync(100_000);
      expect(error).toBeUndefined(); // the audio after 50 s restarted the wait
      await vi.advanceTimersByTimeAsync(11_000);
      expect(error?.message).toMatch(/sent nothing for 60 seconds/);
      expect(FakeSocket.last.closed).toBe(true);
    });

    it('should wait as long as the text is still being written', async () => {
      const { stream } = await model.doStream({
        text: textStream('Hi. ', false),
      });
      const ended = vi.fn();
      read(stream).then(ended, ended);

      await vi.advanceTimersByTimeAsync(600_000);
      expect(ended).not.toHaveBeenCalled();
      expect(sentText()).toStrictEqual(['start', 'Hi. ', 'flush']);
    });
  });

  it('should stop the token request and the text source on abort', async () => {
    const abort = new AbortController();
    const cancel = vi.fn();
    const result = hangingModel().doStream({
      text: new ReadableStream({ cancel }),
      abortSignal: abort.signal,
    });
    setTimeout(() => abort.abort(), 5);

    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('should report a refused format at once when the text source hangs', async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}));

    await expect(
      model.doStream({
        text: new ReadableStream({ cancel }),
        outputFormat: { type: 'audio/mpeg' },
      }),
    ).rejects.toThrow(/cannot stream/);
    expect(cancel).toHaveBeenCalledTimes(1);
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

    await expect(
      model.doStream({
        text: new ReadableStream(),
        outputFormat: 'pcm' as never,
      }),
    ).rejects.toThrow('Aniwaffle cannot stream "pcm"');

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
