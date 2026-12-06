import type { LogEntry } from "../log/schema";
import { getEntry } from "../models/catalogue";
import { runKey } from "../state/store";
import type { Clip, ModelId } from "../types";
import type { RunState } from "./runner";

/**
 * Clips with replay models that have not been run yet: no run state and no measured log entry.
 * Clips with nothing left to run are omitted.
 */
export function unprocessedRuns(
  clips: Clip[],
  runs: Record<string, RunState>,
  entries: { key: number; entry: LogEntry }[],
): { clip: Clip; models: ModelId[] }[] {
  const done = new Set<string>();
  for (const { entry } of entries) if (!entry.run.warmup) done.add(runKey(entry.clipId, entry.model));
  const out: { clip: Clip; models: ModelId[] }[] = [];
  for (const clip of clips) {
    const models = clip.models.filter((m) => {
      if (getEntry(m).mode !== "replay") return false;
      const key = runKey(clip.id, m);
      return !runs[key] && !done.has(key);
    });
    if (models.length > 0) out.push({ clip, models });
  }
  return out;
}
