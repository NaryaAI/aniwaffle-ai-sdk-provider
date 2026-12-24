'use client';

import { useState } from 'react';

export function Speak({ voices }: { voices: { id: string; name: string }[] }) {
  const [text, setText] = useState(
    '<happy>おかえりなさい！</happy>今日はどんな一日だった？',
  );
  const [voice, setVoice] = useState('builtin_voice_068');
  const [audio, setAudio] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function speak() {
    setBusy(true);
    setAudio(undefined);
    setError(undefined);
    try {
      const response = await fetch('/api/speak', {
        method: 'POST',
        body: JSON.stringify({ text, voice }),
      });
      if (response.ok) setAudio(URL.createObjectURL(await response.blob()));
      else setError(await response.text());
    } catch {
      setError('Could not reach this app’s server.');
    }
    setBusy(false);
  }

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-12 text-lg">
      <h1 className="text-2xl font-semibold">Aniwaffle + AI SDK</h1>
      <select
        className="rounded border p-3"
        value={voice}
        onChange={event => setVoice(event.target.value)}
      >
        {voices.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <textarea
        rows={3}
        className="rounded border p-3"
        value={text}
        onChange={event => setText(event.target.value)}
      />
      <button
        onClick={speak}
        disabled={busy}
        className="rounded bg-blue-600 p-3 text-white"
      >
        {busy ? 'Generating…' : 'Speak'}
      </button>
      {error && <p className="break-words text-red-600">{error}</p>}
      {audio && <audio src={audio} controls autoPlay className="w-full" />}
    </main>
  );
}
