/** Skips near-silent audio and drops text Whisper is known to invent on silence. */

/** Audio quieter than this (RMS over the whole buffer) is not decoded. */
export const NEAR_SILENT_DBFS = -55;
/** Utterances shorter than this (speech time) or quieter than QUIET_DBFS may yield stock phrases. */
export const SHORT_SPEECH_MS = 1000;
export const QUIET_DBFS = -45;

/** Phrases Whisper tends to produce for silence or noise, compared after normalising. */
const STOCK_PHRASES = new Set(["you", "thank you", "thanks for watching", "bye"]);

export interface AudioMeasure {
  /** Time above the speech threshold. */
  speechMs: number;
  /** RMS level of the decoded buffer. */
  rmsDbfs: number;
}

export function toDbfs(rms: number): number {
  return rms > 0 ? Math.max(-120, 20 * Math.log10(rms)) : -120;
}

/** Whether a buffer is worth decoding at all. */
export function shouldDecode(m: AudioMeasure): boolean {
  return m.speechMs > 0 && m.rmsDbfs >= NEAR_SILENT_DBFS;
}

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when `text` should be shown as nothing: empty text, text made only of bracketed tags
 * such as "[BLANK_AUDIO]" or "(silence)", or a stock phrase from a very short or very quiet utterance.
 */
export function isHallucination(text: string, m: AudioMeasure): boolean {
  const untagged = text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ");
  const words = normalise(untagged);
  if (words.length === 0) return true;
  if (STOCK_PHRASES.has(words)) return m.speechMs < SHORT_SPEECH_MS || m.rmsDbfs < QUIET_DBFS;
  return false;
}
