import { isDownloadDeclined, type LogEntry } from "../log/schema";
import type { Condition, ModelId } from "../types";
import { median } from "./accuracy";

export interface ModelSummary {
  model: ModelId;
  runs: number;
  medianWer: number | null;
  medianProcessingMs: number | null;
  medianRtf: number | null;
  medianFirstTextMs: number | null;
  failureRate: number;
}

function nums(entries: LogEntry[], pick: (e: LogEntry) => number | null): number[] {
  return entries.filter((e) => e.error === null).map(pick).filter((v): v is number => v !== null);
}

export function summarise(entries: LogEntry[], condition?: Condition): ModelSummary[] {
  const groups = new Map<ModelId, LogEntry[]>();
  for (const e of entries) {
    // Declined downloads stay in the log but are not runs of the model.
    if (e.run.warmup || e.run.concurrentRecording || isDownloadDeclined(e)) continue;
    if (condition !== undefined && e.tags.condition !== condition) continue;
    const g = groups.get(e.model);
    if (g) g.push(e);
    else groups.set(e.model, [e]);
  }
  return [...groups].map(([model, es]) => ({
    model,
    runs: es.length,
    medianWer: median(nums(es, (e) => e.accuracy.wer)),
    medianProcessingMs: median(nums(es, (e) => e.timings.processingMs)),
    medianRtf: median(nums(es, (e) => e.timings.rtf)),
    medianFirstTextMs: median(nums(es, (e) => e.timings.firstTextMs)),
    failureRate: es.filter((e) => e.error !== null).length / es.length,
  }));
}
