import type { LogEntry } from "../log/schema";
import { entryVariantKey, isLocalVariantKey } from "../models/variant";
import { runKey } from "../state/store";
import type { Clip, LocalBackend, LocalVariantKey } from "../types";
import type { RunState } from "./runner";

/** `clipId:variant` keys that have a measured (non-warm-up) log entry. */
function finishedKeys(entries: { key: number; entry: LogEntry }[], legacy: LocalBackend): Set<string> {
  const done = new Set<string>();
  for (const { entry } of entries) if (!entry.run.warmup) done.add(runKey(entry.clipId, entryVariantKey(entry, legacy)));
  return done;
}

/**
 * The models to run on one clip: all of `models`, or only those with no run state and no measured
 * entry yet when `includeFinished` is false.
 */
export function variantsToRun(
  clipId: string,
  models: LocalVariantKey[],
  runs: Record<string, RunState>,
  entries: { key: number; entry: LogEntry }[],
  legacy: LocalBackend,
  includeFinished: boolean,
): LocalVariantKey[] {
  if (includeFinished) return models;
  const done = finishedKeys(entries, legacy);
  return models.filter((v) => !runs[runKey(clipId, v)] && !done.has(runKey(clipId, v)));
}

/**
 * Clips with local variants that have not been run yet: no run state and no measured log entry.
 * Clips with nothing left to run are omitted. `legacy` assigns older entries without a backend.
 */
export function unprocessedRuns(
  clips: Clip[],
  runs: Record<string, RunState>,
  entries: { key: number; entry: LogEntry }[],
  legacy: LocalBackend,
): { clip: Clip; variants: LocalVariantKey[] }[] {
  const done = finishedKeys(entries, legacy);
  const out: { clip: Clip; variants: LocalVariantKey[] }[] = [];
  for (const clip of clips) {
    const variants = clip.models.filter((v): v is LocalVariantKey => {
      if (!isLocalVariantKey(v)) return false;
      const key = runKey(clip.id, v);
      return !runs[key] && !done.has(key);
    });
    if (variants.length > 0) out.push({ clip, variants });
  }
  return out;
}
