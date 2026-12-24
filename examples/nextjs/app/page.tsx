import { aniwaffle } from '@aniwaffle/ai-sdk-provider';
import { connection } from 'next/server';
import { Speak } from './speak';

export const instant = false; // wait for the voice list before showing the page

export default async function Home() {
  await connection(); // load the voices per visit, not at build time
  const voices = await aniwaffle.listVoices();
  return (
    <Speak voices={voices.filter(({ id }) => id.startsWith('builtin_'))} />
  );
}
