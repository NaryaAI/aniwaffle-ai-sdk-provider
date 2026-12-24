import { aniwaffle } from '@aniwaffle/ai-sdk-provider';
import { generateSpeech } from 'ai';

export async function POST(request: Request) {
  const { text, voice } = await request.json();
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
