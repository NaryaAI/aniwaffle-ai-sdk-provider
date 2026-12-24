# Aniwaffle provider for the AI SDK

[Aniwaffle](https://aniwaffle.com) text-to-speech for the [AI SDK](https://ai-sdk.dev): anime-style character voices that act out tags such as `<happy>…</happy>` and `[laughing]`.

## Install

You need Node.js 22 or later, AI SDK 7 and an [Aniwaffle API key](https://aniwaffle.com/app/keys).

```bash
npm install ai @aniwaffle/ai-sdk-provider
```

Set your key in the terminal, or in the `.env` file of a framework that reads one:

```bash
export ANIWAFFLE_API_KEY=awp_...
```

Use the provider on a server only. In a browser, everyone could read your key.

## Speak

```ts
import { writeFile } from 'node:fs/promises';
import { aniwaffle } from '@aniwaffle/ai-sdk-provider';
import { generateSpeech } from 'ai';

const { audio } = await generateSpeech({
  model: aniwaffle.speech('waffle:0.1-flash-preview'),
  voice: 'builtin_voice_068', // Kohana
  text: '<happy>おかえりなさい！</happy>今日はどんな一日だった？',
});

await writeFile('speech.mp3', audio.uint8Array);
```

Save this as `speak.ts` in a project with `"type": "module"` in its `package.json`, and run `node speak.ts`. That needs Node.js 22.18 or later. With an older version, save it as `speak.mjs`.

| Setting | Values |
| --- | --- |
| `model` | `waffle:0.1-flash-preview`, `waffle:0.1-preview` (stronger acting) or `waffle:0.1-stereo-preview` (two channels, position tags) |
| `voice` | A voice ID. Default: `builtin_voice_068` (Kohana) |
| `outputFormat` | `mp3` (default), `wav`, `aac`, `pcm` (24 kHz), `pcm_44100` or `pcm_48000`. The stereo model has no `aac`. |

`speed`, `instructions` and `language` have no effect and return a warning. Direct the voice with [tags](https://aniwaffle.com/docs/emotion-tags) in the text.

Tags such as `<happy>` and `[laughing]` go to Aniwaffle as you write them. Other `[`, `<` and `\` are spoken as characters, and a Markdown link is spoken as its words. If your language model writes its reasoning into the text, take it out with the AI SDK's [`extractReasoningMiddleware`](https://ai-sdk.dev/docs/reference/ai-sdk-core/extract-reasoning-middleware).

## Choose a voice

```ts
const voices = await aniwaffle.listVoices();
// [{ id: 'builtin_voice_068', name: 'Kohana', capabilities: [...], commercialUse: 'allowed' }, ...]
```

`commercialUse` says whether audio made with that voice may be used commercially: `allowed`, `prohibited` or `unspecified` (Aniwaffle makes no statement).

## Stream

`experimental_streamSpeech` can start to speak while the text is still being written:

```ts
import { aniwaffle } from '@aniwaffle/ai-sdk-provider';
import { experimental_streamSpeech as streamSpeech } from 'ai';

async function* textStream() {
  yield 'Your tea is ready. ';
  yield 'Be careful, ';
  yield 'it is still hot!';
}

const { audioStream } = streamSpeech({
  model: aniwaffle.speech('waffle:0.1-flash-preview'),
  text: textStream(), // or the textStream of streamText()
});

for await (const chunk of audioStream) {
  // 16-bit mono PCM at 24 kHz
}
```

`outputFormat` can be `{ type: 'audio/pcm', rate: 24000 }` (also 44100 or 48000) or `{ type: 'audio/aac' }`.

- A sentence is sent early once it is clearly over: a full stop needs a space after it, and open tags need their closing tag. Text that is already there is sent in one piece.
- One stream takes up to 20,000 characters and one voice.
- Streaming uses the global `WebSocket`. Your `headers` and `fetch` apply to the HTTP request before it, not to the WebSocket. The same goes for the `X-Aniwaffle-Client` header, which tells Aniwaffle that a request comes from this package and its version.

There is a small Next.js page for local use in [examples/nextjs](examples/nextjs).

## Provider options

```ts
providerOptions: {
  aniwaffle: { realtime: true, contextId: 'turn-7', partnerSessionId: 'call-42' },
}
```

| Option | Use |
| --- | --- |
| `realtime` | Priority for live conversations. Streams always have it. |
| `contextId` | Your ID for this line, up to 200 characters |
| `partnerSessionId` | Your ID for the conversation, up to 200 characters |

`generateSpeech` applies them with the `aac` and `pcm` formats only, and warns with `mp3` and `wav`.

When Aniwaffle reports them, `providerMetadata.aniwaffle` has `requestId`, `audioDurationMs` and `costUsd`. `generateSpeech` adds `format`, `channels` and `billedAudioMs`.

## Settings

```ts
import { createAniwaffle } from '@aniwaffle/ai-sdk-provider';

const aniwaffle = createAniwaffle({
  apiKey: process.env.MY_KEY, // default: ANIWAFFLE_API_KEY
  baseURL: 'https://jp.aniwaffle.com/v1', // for listeners in Japan
});
```

You can also set `headers` and `fetch`.

- `ANIWAFFLE_API_KEY` is only sent to `aniwaffle.com` and `jp.aniwaffle.com`. For any other `baseURL`, such as your own proxy, pass `apiKey` too. It must be `https`, except on localhost.
- Redirects are not followed.
- To pass a model between [workflow](https://useworkflow.dev) steps, set the key as `ANIWAFFLE_API_KEY`. A model with `apiKey` or `headers` set in code is refused there, because they would be stored with the workflow. A custom `fetch` is not kept.
- If you compile with `skipLibCheck: false`, install `@types/json-schema`. The AI SDK's own types need it.

## Errors

When Aniwaffle refuses a request, you get an `APICallError`. Its message is the reason Aniwaffle gives, and `error.data.code` is one of these [error codes](https://aniwaffle.com/docs/errors). Other problems look different:

| Problem | Error |
| --- | --- |
| No key, or a key with characters it cannot have | `LoadAPIKeyError` |
| Wrong `baseURL`, model ID, provider option or stream format | `InvalidArgumentError` |
| No connection, or an answer that is not from Aniwaffle | `APICallError` without `data` |
| Still failing after the AI SDK's retries | `RetryError`, with the last error in `lastError` |

- The Free plan accepts 500 characters per request and paid plans 20,000. Split longer text at sentence ends.
- To make sure a retry is never generated twice, pass `headers: { 'Idempotency-Key': crypto.randomUUID() }` to `generateSpeech`. For 24 hours, the same key with the same request returns the same audio.
- To set your own time limit, pass `abortSignal: AbortSignal.timeout(30_000)`. A stream also fails when it does not open within 30 seconds, or when Aniwaffle sends nothing for 60 seconds after the last text.

## Development

```bash
pnpm install
pnpm test
pnpm type-check
pnpm pack
```

[BSD-2-Clause](LICENSE)
