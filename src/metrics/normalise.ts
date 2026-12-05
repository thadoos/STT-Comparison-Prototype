export const NORMALISER_VERSION = "1";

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

export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/\d+(?:\.\d+)?/g, (m) => ` ${numberToWords(m)} `)
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .replace(/(^|[^\p{L}\p{N}])'+|'+(?=[^\p{L}\p{N}]|$)/gu, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
}
