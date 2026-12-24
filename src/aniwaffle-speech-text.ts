const TAG = /<\/?[a-z]+(?::[a-z]+)*>/g;
const ESCAPE_OR_TAG = /\\[[\]<>\\]|<(\/?)[a-z]+(?::[a-z]+)*>/g;

const LINK = /!?\[[^[\]\n]*\]\([^()\n]*\)/g;
const UNFINISHED_LINK = /!?\[[^[\]\n]*(?:\](?:\([^()\n]*)?)?$/;

const SENTENCE_END =
  /(?:[。！？!?…\n]|\.(?=\s))(?:[」』）)"'”’\s]|<\/[a-z:]+>)*/giu;

// In this order: an escape, a link, a sound tag, a paired tag, a stray character.
const MARKUP =
  /\\[[\]<>\\]|!?\[([^[\]\n]*)\]\([^()\n]*\)|\[[a-z]+\]|<\/?[a-z]+(?::[a-z]+)*>|[\\[<]/g;

/**
 * Aniwaffle refuses a request with brackets it does not know. Links become
 * their words, and other `[`, `<` and `\` are escaped, so that they are spoken.
 * Everything with the shape of a tag stays, and Aniwaffle checks it.
 */
export function escapeMarkup(text: string): string {
  return text.replace(MARKUP, (match, label: string | undefined) => {
    if (label != null) return escapeMarkup(label);
    return match.length === 1 ? `\\${match}` : match;
  });
}

/** Whether there is a word or a sound tag, not only spaces and punctuation. */
export function hasSpeech(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.replace(TAG, ''));
}

/**
 * Splits off the sentences that can be spoken now. Aniwaffle starts speaking
 * at a `flush`, which needs words to say and every paired tag closed.
 */
export function takeSentences(text: string): { ready: string; rest: string } {
  const firstWord = text
    .replace(TAG, tag => ' '.repeat(tag.length))
    .search(/[\p{L}\p{N}]/u);
  const unfinishedLink = text.search(UNFINISHED_LINK);
  const tags = [...text.matchAll(ESCAPE_OR_TAG)];
  const links = [...text.matchAll(LINK)];

  let end = 0;
  let depth = 0;
  let nextTag = 0;
  let nextLink = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const candidate = match.index + match[0].length;
    if (unfinishedLink !== -1 && candidate > unfinishedLink) break;

    for (; nextTag < tags.length; nextTag++) {
      const tag = tags[nextTag]!;
      if (tag.index >= candidate) break;
      if (tag[1] === '') depth++;
      if (tag[1] === '/') depth = Math.max(0, depth - 1);
    }
    for (; nextLink < links.length; nextLink++) {
      const link = links[nextLink]!;
      if (link.index + link[0].length > candidate) break;
    }
    const isInsideLink = (links[nextLink]?.index ?? Infinity) < candidate;
    const hasWords = firstWord !== -1 && firstWord < candidate;
    if (depth === 0 && hasWords && !isInsideLink) end = candidate;
  }
  return { ready: text.slice(0, end), rest: text.slice(end) };
}
