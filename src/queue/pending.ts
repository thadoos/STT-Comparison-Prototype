import type { LogEntry } from "../log/schema";
import { entryVariantKey, isWhisperVariantKey } from "../models/variant";
import { runKey } from "../state/store";
import type { Clip, WhisperBackend, WhisperVariantKey } from "../types";
import type { RunState } from "./runner";

/**
 * Clips with Whisper variants that have not been run yet: no run state and no measured log entry.
 * Clips with nothing left to run are omitted. `legacy` assigns older entries without a backend.
 */
export function unprocessedRuns(
  clips: Clip[],
  runs: Record<string, RunState>,
  entries: { key: number; entry: LogEntry }[],
  legacy: WhisperBackend,
): { clip: Clip; variants: WhisperVariantKey[] }[] {
  const done = new Set<string>();
  for (const { entry } of entries) if (!entry.run.warmup) done.add(runKey(entry.clipId, entryVariantKey(entry, legacy)));
  const out: { clip: Clip; variants: WhisperVariantKey[] }[] = [];
  for (const clip of clips) {
    const variants = clip.models.filter((v): v is WhisperVariantKey => {
      if (!isWhisperVariantKey(v)) return false;
      const key = runKey(clip.id, v);
      return !runs[key] && !done.has(key);
    });
    if (variants.length > 0) out.push({ clip, variants });
  }
  return out;
}
