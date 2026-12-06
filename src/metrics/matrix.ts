import { isDownloadDeclined, type LogEntry } from "../log/schema";
import { MODEL_IDS, type Clip, type ModelId } from "../types";
import { median, werPunctOf } from "./accuracy";

/**
 * Metric and the entry field it reads:
 * - wer: accuracy.wer (fraction, null without a reference)
 * - werPunct: accuracy.werPunct, computed from referenceText and finalText for entries stored without it
 * - firstText: timings.firstTextMs (time to first text)
 * - finalLatency: timings.processingMs (time from stop to final text)
 * - rtf: timings.rtf (real-time factor)
 */
export type MatrixMetric = "wer" | "werPunct" | "firstText" | "finalLatency" | "rtf";

export interface MatrixCell {
  entry: LogEntry;
  /** Metric value; null when unavailable (no reference, errored run, not measured). */
  value: number | null;
  error: boolean;
  /** The run finished but produced (almost) no text. */
  empty: boolean;
}

/**
 * Per model and metric. `runs` counts the latest non-warmup, non-declined entry of each clip
 * (errors included); `errors` counts those that failed. mean/median/worst use only the
 * non-error entries that have a value, and worst is the highest value (all metrics: higher is worse).
 */
export interface MatrixTotals {
  runs: number;
  errors: number;
  mean: number | null;
  median: number | null;
  worst: number | null;
}

export interface MatrixRow {
  clip: Clip;
  cells: Partial<Record<ModelId, MatrixCell>>;
}

export interface Matrix {
  models: ModelId[];
  rows: MatrixRow[];
  totals: Partial<Record<ModelId, MatrixTotals>>;
}

function pick(e: LogEntry, metric: MatrixMetric): number | null {
  switch (metric) {
    case "wer":
      return e.accuracy.wer;
    case "werPunct":
      return werPunctOf(e);
    case "firstText":
      return e.timings.firstTextMs;
    case "finalLatency":
      return e.timings.processingMs;
    case "rtf":
      return e.timings.rtf;
  }
}

export function buildMatrix(
  clips: Clip[],
  entries: { key: number; entry: LogEntry }[],
  metric: MatrixMetric,
): Matrix {
  // Latest non-warmup entry per clip and model (later entries win), as in rowsForClip.
  const latest = new Map<string, Map<ModelId, LogEntry>>();
  for (const { entry } of entries) {
    if (entry.run.warmup) continue;
    let byModel = latest.get(entry.clipId);
    if (!byModel) {
      byModel = new Map();
      latest.set(entry.clipId, byModel);
    }
    byModel.set(entry.model, entry);
  }

  const present = new Set<ModelId>();
  for (const c of clips) {
    for (const m of c.models) present.add(m);
    for (const [m, e] of latest.get(c.id) ?? []) if (!isDownloadDeclined(e)) present.add(m);
  }
  const models = MODEL_IDS.filter((m) => present.has(m));

  const rows: MatrixRow[] = [...clips]
    .sort((a, b) => b.index - a.index)
    .map((clip) => {
      const cells: Partial<Record<ModelId, MatrixCell>> = {};
      for (const [model, entry] of latest.get(clip.id) ?? []) {
        const error = entry.error !== null && !isDownloadDeclined(entry);
        cells[model] = {
          entry,
          value: entry.error === null ? pick(entry, metric) : null,
          error,
          empty: entry.error === null && entry.output.suspectEmpty,
        };
      }
      return { clip, cells };
    });

  const totals: Partial<Record<ModelId, MatrixTotals>> = {};
  for (const model of models) {
    let runs = 0;
    let errors = 0;
    const values: number[] = [];
    for (const row of rows) {
      const cell = row.cells[model];
      if (!cell || isDownloadDeclined(cell.entry)) continue;
      runs++;
      if (cell.error) errors++;
      else if (cell.value !== null) values.push(cell.value);
    }
    totals[model] = {
      runs,
      errors,
      mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      median: median(values),
      worst: values.length ? Math.max(...values) : null,
    };
  }
  return { models, rows, totals };
}

export function formatMetric(metric: MatrixMetric, value: number | null): string {
  if (value === null) return "-";
  if (metric === "wer" || metric === "werPunct") {
    const pct = value * 100;
    return pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  }
  if (metric === "rtf") return `${value.toFixed(2)}x`;
  const ms = Math.round(value);
  return ms < 1000 ? `${ms} ms` : `${(value / 1000).toFixed(2)} s`;
}

export function metricTone(metric: MatrixMetric, value: number | null): "good" | "ok" | "bad" | "none" {
  if ((metric !== "wer" && metric !== "werPunct") || value === null) return "none";
  if (value <= 0.1) return "good";
  if (value <= 0.25) return "ok";
  return "bad";
}
