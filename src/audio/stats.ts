import type { AudioStats } from "../types";

export const CLIP_THRESHOLD = 0.99;
export const QUIET_DBFS = -40;
const SILENCE_FLOOR_DBFS = -120;

export function computeStats(pcm: Float32Array, sampleRate: number): AudioStats {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i] ?? 0;
    const a = Math.abs(s);
    if (a > peak) peak = a;
    sumSq += s * s;
  }
  const rms = pcm.length > 0 ? Math.sqrt(sumSq / pcm.length) : 0;
  const rmsDbfs = rms > 0 ? Math.max(SILENCE_FLOOR_DBFS, 20 * Math.log10(rms)) : SILENCE_FLOOR_DBFS;
  return {
    durationMs: (pcm.length / sampleRate) * 1000,
    peak,
    rmsDbfs,
    clipped: peak >= CLIP_THRESHOLD,
    tooQuiet: rmsDbfs < QUIET_DBFS,
  };
}
