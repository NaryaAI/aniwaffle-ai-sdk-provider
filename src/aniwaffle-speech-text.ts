// https://aniwaffle.com/docs/emotion-tags
const SPANS =
  'happy|sad|angry|afraid|disgusted|surprised|embarrassed|aroused|whispering|shouting|center|(?:left|right):(?:near|far)';
const SOUNDS =
  'sighing|gasping|panting|sniffing|laughing|groaning|crying|coughing|licking';

const ESCAPE = String.raw`\\[[\]<>\\]`;
const SPAN_TAG = `</?(?:${SPANS})>`;
const WORDS = String.raw`!?\[(?!(?:${SOUNDS})\])([^[\]\n]*)\]`; // not a sound
const TARGET = String.raw`[^()\s]*(?:\([^()\s]*\)[^()\s]*)*`; // one level of parentheses

const ESCAPE_OR_TAG = new RegExp(`${ESCAPE}|${SPAN_TAG}`, 'g');
const LINK = new RegExp(String.raw`${WORDS}\(${TARGET}\)`, 'g');
const UNFINISHED_LINK = new RegExp(
  String.raw`!?\[[^[\]\n]*(?:\](?:\(${TARGET}(?:\([^()\s]*)?)?)?$`,
);

const SENTENCE_END =
  /(?:[。！？!?…\n]|\.(?=\s))(?:[」』）)"'”’\s]|<\/[a-z:]+>)*/giu;

// In this order: an escape, a tag, a link, a stray character.
const MARKUP = new RegExp(
  String.raw`${ESCAPE}|${SPAN_TAG}|\[(?:${SOUNDS})\]|${LINK.source}|[\\[<]`,
  'g',
);

/**
 * Aniwaffle refuses a request with brackets it does not know. Links become
 * their words, and other `[`, `<` and `\` are escaped, so that they are spoken.
 */
export function escapeMarkup(text: string): string {
  return text.replace(MARKUP, (match, label: string | undefined) => {
    if (label != null) return escapeMarkup(label);
    return match.length === 1 ? `\\${match}` : match;
  });
}

/** Where the first word or sound tag is, or -1 for spaces and punctuation. */
export function findSpeech(text: string): number {
  return text
    .replace(ESCAPE_OR_TAG, match => ' '.repeat(match.length))
    .search(/[\p{L}\p{N}]/u);
}

/**
 * Splits off the sentences that can be spoken now. Aniwaffle starts speaking
 * at a `flush`, which needs words to say and every paired tag closed.
 */
export function takeSentences(text: string): { ready: string; rest: string } {
  const firstWord = findSpeech(text);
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
      if (tag[0].startsWith('</')) depth = Math.max(0, depth - 1);
      else if (tag[0].startsWith('<')) depth++;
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
