import { normalise, normaliseWithPunctuation } from "./normalise";

export interface Accuracy {
  wer: number | null;
  /**
   * WER over `normaliseWithPunctuation` tokens: sentence marks count as words, so missing, extra or wrong
   * marks are errors. Null exactly when `wer` is null (reference without words). Missing on entries
   * stored before normaliser version "2"; use `werWithPunctuation` for those.
   */
  werPunct: number | null;
  subs: number | null;
  dels: number | null;
  ins: number | null;
  cer: number | null;
  exactMatch: boolean | null;
}

interface Counts { subs: number; dels: number; ins: number }

function align(ref: string[], hyp: string[]): Counts {
  const n = ref.length;
  const m = hyp.length;
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const at = (i: number, j: number): number => d[i]?.[j] ?? 0;
  for (let i = 0; i <= n; i++) (d[i] as number[])[0] = i;
  for (let j = 0; j <= m; j++) (d[0] as number[])[j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      (d[i] as number[])[j] = Math.min(at(i - 1, j - 1) + cost, at(i - 1, j) + 1, at(i, j - 1) + 1);
    }
  }
  const c: Counts = { subs: 0, dels: 0, ins: 0 };
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && at(i, j) === at(i - 1, j - 1) + (ref[i - 1] === hyp[j - 1] ? 0 : 1)) {
      if (ref[i - 1] !== hyp[j - 1]) c.subs++;
      i--; j--;
    } else if (i > 0 && at(i, j) === at(i - 1, j) + 1) {
      c.dels++; i--;
    } else {
      c.ins++; j--;
    }
  }
  return c;
}

function tokens(s: string): string[] {
  return s === "" ? [] : s.split(" ");
}

/**
 * Word error rate counting punctuation marks as tokens (case-insensitive). Null when the reference has
 * no words (a reference of only marks is null too, matching `wer`). Marks the reference lacks count as insertions.
 */
export function wordErrorRateWithPunctuation(reference: string, hypothesis: string): number | null {
  if (normalise(reference) === "") return null;
  const ref = tokens(normaliseWithPunctuation(reference));
  const hyp = tokens(normaliseWithPunctuation(hypothesis));
  const c = align(ref, hyp);
  return (c.subs + c.dels + c.ins) / ref.length;
}

/** Same as `wordErrorRateWithPunctuation` for entry-like objects; also computes it for old entries lacking `accuracy.werPunct`. */
export function werWithPunctuation(e: { referenceText: string; finalText: string }): number | null {
  return wordErrorRateWithPunctuation(e.referenceText, e.finalText);
}

/** `accuracy.werPunct` of an entry, computed on the fly when an old stored entry lacks it. */
export function werPunctOf(e: { referenceText: string; finalText: string; accuracy: { werPunct?: number | null } }): number | null {
  return e.accuracy.werPunct !== undefined ? e.accuracy.werPunct : werWithPunctuation(e);
}

export function computeAccuracy(reference: string, hypothesis: string): Accuracy {
  const ref = normalise(reference);
  if (ref === "") return { wer: null, werPunct: null, subs: null, dels: null, ins: null, cer: null, exactMatch: null };
  const hyp = normalise(hypothesis);
  const refWords = ref.split(" ");
  const hypWords = hyp === "" ? [] : hyp.split(" ");
  const w = align(refWords, hypWords);
  const refChars = [...ref.replace(/ /g, "")];
  const hypChars = [...hyp.replace(/ /g, "")];
  const ch = align(refChars, hypChars);
  return {
    wer: (w.subs + w.dels + w.ins) / refWords.length,
    werPunct: wordErrorRateWithPunctuation(reference, hypothesis),
    subs: w.subs,
    dels: w.dels,
    ins: w.ins,
    cer: (ch.subs + ch.dels + ch.ins) / refChars.length,
    exactMatch: ref === hyp,
  };
}

export function isSuspectEmpty(text: string): boolean {
  return normalise(text).length < 2;
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}
