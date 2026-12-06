/** SentencePiece word-start marker used by the Parakeet vocabulary. */
const WORD_START = "▁";

/** Parses `vocab.txt` (`token id` per line) into tokens indexed by id; the blank token is last. */
export function parseVocab(text: string): string[] {
  const tokens: string[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const cut = line.lastIndexOf(" ");
    tokens[Number(line.slice(cut + 1))] = line.slice(0, cut);
  }
  return tokens;
}

/** Control tokens such as `<|nospeech|>`, `<unk>`, `<pad>` and the trailing `<blk>`. */
function isSpecial(token: string): boolean {
  return token === "<blk>" || token === "<unk>" || token === "<pad>" || (token.startsWith("<|") && token.endsWith("|>"));
}

export function detokenize(ids: readonly number[], vocab: readonly string[]): string {
  let text = "";
  for (const id of ids) {
    const token = vocab[id];
    if (token === undefined || isSpecial(token)) continue;
    text += token;
  }
  return text.replaceAll(WORD_START, " ").trim();
}
