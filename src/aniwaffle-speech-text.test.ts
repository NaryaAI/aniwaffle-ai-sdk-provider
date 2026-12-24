import { describe, expect, it } from 'vitest';
import { escapeMarkup, takeSentences } from './aniwaffle-speech-text';

describe('escapeMarkup', () => {
  it.each([
    [
      '<happy>おかえり！</happy> [laughing]',
      '<happy>おかえり！</happy> [laughing]',
    ],
    ['<left:near>Hi</left:near>', '<left:near>Hi</left:near>'],
    ['Press \\[Enter\\]', 'Press \\[Enter\\]'],
    ['Press [Enter]', 'Press \\[Enter]'],
    ['See [1] and list[0]', 'See \\[1] and list\\[0]'],
    ['I <3 you, a < b', 'I \\<3 you, a \\< b'],
    ['C:\\temp', 'C:\\\\temp'],
    ['Read [the guide](https://example.com/a?b=1).', 'Read the guide.'],
    ['![A cat](cat.png) sleeps', 'A cat sleeps'],
    ['[a < b](x)', 'a \\< b'],
  ])('should turn %j into %j', (text, expected) => {
    expect(escapeMarkup(text)).toBe(expected);
  });
});

describe('takeSentences', () => {
  it.each([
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
    ['Hi! See [this! one](http://a.b/?c', 'Hi! '],
    [
      'Hi! See [this! one](http://a.b/?c) now! Ok',
      'Hi! See [this! one](http://a.b/?c) now! ',
    ],
  ])('should take from %j the sentences %j', (text, ready) => {
    expect(takeSentences(text)).toStrictEqual({
      ready,
      rest: text.slice(ready.length),
    });
  });

  it('should stay fast when a tag is never closed', () => {
    const text = '<sad>' + 'あ。'.repeat(9_990);
    const start = Date.now();
    for (let i = 0; i < 20; i++) takeSentences(text);

    expect(Date.now() - start).toBeLessThan(2_000);
  });
});
