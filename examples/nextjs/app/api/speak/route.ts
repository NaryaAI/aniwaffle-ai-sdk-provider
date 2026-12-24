// For local use. Everyone who can reach this route spends your credits, so add
// a sign-in and a rate limit before you deploy it.
import { aniwaffle } from '@aniwaffle/ai-sdk-provider';
import { generateSpeech } from 'ai';
import { voices } from '../../voices';

const MAX_CHARACTERS = 500;
const MAX_BODY_BYTES = 10_000;

export async function POST(request: Request) {
  // A body without a length is refused too.
  if (!(Number(request.headers.get('content-length')) <= MAX_BODY_BYTES)) {
    return new Response('The request is too large.', { status: 413 });
  }
  const { text, voice } = await request.json();
  if (typeof text !== 'string' || text.length > MAX_CHARACTERS) {
    return new Response(`Use up to ${MAX_CHARACTERS} characters.`, {
      status: 400,
    });
  }
  if (!voices.some(({ id }) => id === voice)) {
    return new Response('Choose a voice from the list.', { status: 400 });
  }

  try {
    const { audio } = await generateSpeech({
      model: aniwaffle.speech('waffle:0.1-flash-preview'),
      voice,
      text,
      outputFormat: 'mp3',
      abortSignal: request.signal,
    });
    return new Response(new Uint8Array(audio.uint8Array), {
      headers: { 'Content-Type': audio.mediaType },
    });
  } catch (error) {
    return new Response((error as Error).message, { status: 500 });
  }
}
