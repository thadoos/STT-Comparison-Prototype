import type { WhisperVariantKey } from "../types";

export interface PendingRun {
  clipId: string;
  clipIndex: number;
  /** The run target: a Whisper model on one backend. */
  variant: WhisperVariantKey;
}

export interface PlannedVariant {
  variant: WhisperVariantKey;
  clipIds: string[];
}

/** Fisher-Yates shuffle. Returns a new array; `xs` is not modified. */
export function shuffle<T>(xs: readonly T[], rand: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Groups pending runs by variant (model and backend), shuffles the variant order, then moves the
 * already loaded variant (if it is in the batch) to the front so it is not reloaded. The same model
 * loaded on the other backend does not count as loaded. Clips within a variant run in recorded order.
 */
export function planBatch(
  pending: readonly PendingRun[],
  loaded: WhisperVariantKey | null,
  rand: () => number,
): PlannedVariant[] {
  const groups = new Map<WhisperVariantKey, PendingRun[]>();
  for (const p of pending) {
    const g = groups.get(p.variant);
    if (g) g.push(p);
    else groups.set(p.variant, [p]);
  }
  const variants = shuffle([...groups.keys()], rand);
  const loadedAt = loaded === null ? -1 : variants.indexOf(loaded);
  if (loadedAt > 0) {
    variants.splice(loadedAt, 1);
    variants.unshift(loaded as WhisperVariantKey);
  }
  return variants.map((variant) => ({
    variant,
    clipIds: [...(groups.get(variant) ?? [])].sort((a, b) => a.clipIndex - b.clipIndex).map((p) => p.clipId),
  }));
}
