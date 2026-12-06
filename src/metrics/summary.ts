import { isSkippedRun, type LogEntry } from "../log/schema";
import { entryVariantKey, VARIANT_KEYS, variantOf } from "../models/variant";
import type { Condition, ModelId, VariantKey, WhisperBackend } from "../types";
import { median, werPunctOf } from "./accuracy";

/** Summary of one variant: a model on one backend (null for Web Speech). */
export interface ModelSummary {
  variant: VariantKey;
  model: ModelId;
  backend: WhisperBackend | null;
  runs: number;
  medianWer: number | null;
  /** Median word error rate counting punctuation; computed for old entries lacking it. */
  medianWerPunct: number | null;
  meanWer: number | null;
  meanWerPunct: number | null;
  medianProcessingMs: number | null;
  medianRtf: number | null;
  medianFirstTextMs: number | null;
  failureRate: number;
}

function nums(entries: LogEntry[], pick: (e: LogEntry) => number | null): number[] {
  return entries.filter((e) => e.error === null).map(pick).filter((v): v is number => v !== null);
}

function mean(xs: number[]): number | null {
  return xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * One summary per variant, in display order. `legacy` assigns older Whisper entries that name no
 * backend (see `entryVariantKey`).
 */
export function summarise(entries: LogEntry[], legacy: WhisperBackend, condition?: Condition): ModelSummary[] {
  const groups = new Map<VariantKey, LogEntry[]>();
  for (const e of entries) {
    // Declined downloads stay in the log but are not runs of the model.
    if (e.run.warmup || e.run.concurrentRecording || isSkippedRun(e)) continue;
    if (condition !== undefined && e.tags.condition !== condition) continue;
    const key = entryVariantKey(e, legacy);
    const g = groups.get(key);
    if (g) g.push(e);
    else groups.set(key, [e]);
  }
  return VARIANT_KEYS.flatMap((variant) => {
    const es = groups.get(variant);
    if (!es) return [];
    const v = variantOf(variant);
    return [summaryOf(variant, v.model, v.backend, es)];
  });
}

function summaryOf(variant: VariantKey, model: ModelId, backend: WhisperBackend | null, es: LogEntry[]): ModelSummary {
  return {
    variant,
    model,
    backend,
    runs: es.length,
    medianWer: median(nums(es, (e) => e.accuracy.wer)),
    medianWerPunct: median(nums(es, werPunctOf)),
    meanWer: mean(nums(es, (e) => e.accuracy.wer)),
    meanWerPunct: mean(nums(es, werPunctOf)),
    medianProcessingMs: median(nums(es, (e) => e.timings.processingMs)),
    medianRtf: median(nums(es, (e) => e.timings.rtf)),
    medianFirstTextMs: median(nums(es, (e) => e.timings.firstTextMs)),
    failureRate: es.filter((e) => e.error !== null).length / es.length,
  };
}
