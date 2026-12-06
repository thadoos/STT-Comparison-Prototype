/**
 * Normaliser versions:
 * - "1": `normalise` only.
 * - "2": adds `normaliseWithPunctuation` (`normalise` itself is unchanged). Entries carry
 *   `accuracy.werPunct`, which "1" entries lack.
 *
 * Two variants are used for error rates:
 * - `normalise`: lowercase, numbers to words, and ALL punctuation removed. Basis of the normal WER and CER,
 *   which therefore ignore case and punctuation.
 * - `normaliseWithPunctuation`: the same, except the sentence marks `. , ? ! ; :` are kept as standalone
 *   tokens, so missing, extra or wrong marks count as errors. Still case-insensitive, to isolate punctuation.
 *   Basis of `accuracy.werPunct`.
 */
export const NORMALISER_VERSION = "2";

const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

function below1000(n: number): string[] {
  const out: string[] = [];
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h > 0) out.push(ONES[h] ?? "", "hundred");
  if (r >= 20) {
    out.push(TENS[Math.floor(r / 10)] ?? "");
    if (r % 10 > 0) out.push(ONES[r % 10] ?? "");
  } else if (r > 0) {
    out.push(ONES[r] ?? "");
  }
  return out;
}

function digitsToWords(digits: string): string {
  const stripped = digits.replace(/^0+(?=\d)/, "");
  if (stripped.length > 9 || (digits.length > 1 && digits.startsWith("0"))) {
    return [...digits].map((d) => ONES[Number(d)] ?? "").join(" ");
  }
  let n = Number(stripped);
  if (n === 0) return "zero";
  const parts: string[] = [];
  for (const [size, name] of [[1_000_000, "million"], [1000, "thousand"]] as const) {
    const q = Math.floor(n / size);
    if (q > 0) parts.push(...below1000(q), name);
    n %= size;
  }
  parts.push(...below1000(n));
  return parts.join(" ");
}

function numberToWords(token: string): string {
  const [int = "", frac] = token.split(".");
  const intWords = digitsToWords(int);
  if (frac === undefined) return intWords;
  return `${intWords} point ${[...frac].map((d) => ONES[Number(d)] ?? "").join(" ")}`;
}

function prepare(text: string, keepMarks: boolean): string {
  const base = text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/\d+(?:\.\d+)?/g, (m) => ` ${numberToWords(m)} `)
    .replace(/[‘’]/g, "'");
  // The ellipsis character counts as a full stop when marks are kept.
  const marked = keepMarks ? base.replace(/…/g, ".") : base;
  const stripMarks = keepMarks ? /[^\p{L}\p{N}'\s.,?!;:]/gu : /[^\p{L}\p{N}'\s]/gu;
  return marked.replace(stripMarks, " ").replace(/(^|[^\p{L}\p{N}])'+|'+(?=[^\p{L}\p{N}]|$)/gu, "$1 ");
}

/** Lowercase, numbers to words, all punctuation removed. Words separated by single spaces. */
export function normalise(text: string): string {
  return prepare(text, false).replace(/\s+/g, " ").trim();
}

/**
 * Like `normalise`, but the marks `. , ? ! ; :` are kept as their own tokens: "ok?" gives "ok ?".
 * Only adjacent identical marks collapse to one token ("..." gives "."); different marks stay separate
 * ("?!" gives "? !"). Every mark is split from its word, so "e.g." gives "e . g ." (two marks, as the
 * dots are not adjacent). Quotes, brackets, hyphens and dashes are treated as spaces, as in `normalise`.
 * Decimal points inside numbers are already words ("3.5" gives "three point five") before marks are kept.
 */
export function normaliseWithPunctuation(text: string): string {
  return prepare(text, true)
    .replace(/([.,?!;:])\1+/g, "$1")
    .replace(/([.,?!;:])/g, " $1 ")
    .replace(/\s+/g, " ")
    .trim();
}
