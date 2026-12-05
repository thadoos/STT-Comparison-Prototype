import type { ModelId } from "../types";

export interface PendingRun {
  clipId: string;
  clipIndex: number;
  model: ModelId;
}

export interface PlannedModel {
  model: ModelId;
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
 * Groups pending runs by model, shuffles the model order, then moves the already loaded model
 * (if it is in the batch) to the front so it is not reloaded. Clips within a model run in recorded order.
 */
export function planBatch(pending: readonly PendingRun[], loaded: ModelId | null, rand: () => number): PlannedModel[] {
  const groups = new Map<ModelId, PendingRun[]>();
  for (const p of pending) {
    const g = groups.get(p.model);
    if (g) g.push(p);
    else groups.set(p.model, [p]);
  }
  const models = shuffle([...groups.keys()], rand);
  const loadedAt = loaded === null ? -1 : models.indexOf(loaded);
  if (loadedAt > 0) {
    models.splice(loadedAt, 1);
    models.unshift(loaded as ModelId);
  }
  return models.map((model) => ({
    model,
    clipIds: [...(groups.get(model) ?? [])].sort((a, b) => a.clipIndex - b.clipIndex).map((p) => p.clipId),
  }));
}
