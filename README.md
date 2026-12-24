# Aniwaffle provider for the AI SDK

[Aniwaffle](https://aniwaffle.com) text-to-speech for the [AI SDK](https://ai-sdk.dev): anime-style character voices that act out tags such as `<happy>…</happy>` and `[laughing]`.

## Install

You need Node.js 22 or later, AI SDK 7 and an [Aniwaffle API key](https://aniwaffle.com/app/keys).

```bash
npm install ai @aniwaffle/ai-sdk-provider
```

Set your key as an environment variable:

```bash
ANIWAFFLE_API_KEY=awp_...
```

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

| Setting | Values |
| --- | --- |
| `model` | `waffle:0.1-flash-preview`, `waffle:0.1-preview` (stronger acting) or `waffle:0.1-stereo-preview` (two channels, position tags) |
| `voice` | A voice ID. Default: `builtin_voice_068` (Kohana) |
| `outputFormat` | `mp3` (default), `wav`, `aac`, `pcm` (24 kHz), `pcm_44100` or `pcm_48000`. The stereo model has no `aac`. |

`speed`, `instructions` and `language` have no effect and return a warning. Direct the voice with [tags](https://aniwaffle.com/docs/emotion-tags) in the text.

## Choose a voice

```ts
const voices = await aniwaffle.listVoices();
// [{ id: 'builtin_voice_068', name: 'Kohana', capabilities: [...], commercialUse: 'allowed' }, ...]
```

`commercialUse` says whether audio made with that voice may be used commercially.

## Stream

`experimental_streamSpeech` starts to speak while the text is still being written. The provider sends each sentence as soon as it is complete.

```ts
import { aniwaffle } from '@aniwaffle/ai-sdk-provider';
import { experimental_streamSpeech as streamSpeech, streamText } from 'ai';

const { textStream } = streamText({ model, prompt: 'Tell me a short story.' });

const { audioStream } = streamSpeech({
  model: aniwaffle.speech('waffle:0.1-flash-preview'),
  text: textStream,
});

for await (const chunk of audioStream) {
  // 16-bit mono PCM at 24 kHz
}
```

`outputFormat` can be `{ type: 'audio/pcm', rate: 24000 }` (also 44100 or 48000) or `{ type: 'audio/aac' }`. Streaming uses the global `WebSocket`.

There is a small Next.js page in [examples/nextjs](examples/nextjs).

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

`providerMetadata.aniwaffle` returns `requestId`, `audioDurationMs` and `costUsd`. `generateSpeech` adds `format`, `channels` and `billedAudioMs`.

## Settings

```ts
import { createAniwaffle } from '@aniwaffle/ai-sdk-provider';

const aniwaffle = createAniwaffle({
  apiKey: process.env.MY_KEY, // default: ANIWAFFLE_API_KEY
  baseURL: 'https://jp.aniwaffle.com/v1', // for listeners in Japan
});
```

You can also set `headers` and `fetch`.

## Errors

A failed request throws an `APICallError`. Its message is the reason Aniwaffle gives, and `error.data.code` is one of these [error codes](https://aniwaffle.com/docs/errors).

- The Free plan accepts 500 characters per request and paid plans 20,000. Split longer text at sentence ends.
- The AI SDK retries busy answers and lost connections. To make sure a retry is never generated twice, pass `headers: { 'Idempotency-Key': crypto.randomUUID() }` to `generateSpeech`.

## Development

```bash
pnpm install
pnpm test
pnpm type-check
pnpm pack
```

[BSD-2-Clause](LICENSE)
