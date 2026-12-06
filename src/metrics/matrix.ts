import { isSkippedRun, type LogEntry } from "../log/schema";
import { entryVariantKey, sortVariants } from "../models/variant";
import type { Clip, VariantKey, LocalBackend } from "../types";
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
 * Per variant (model and backend) and metric. `runs` counts the latest non-warmup, non-skipped entry of each clip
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
  cells: Partial<Record<VariantKey, MatrixCell>>;
}

/**
 * Columns are variants: the same model on WebGPU and on WASM are two columns. `variants` are the columns
 * shown (the filter applied); `allVariants` are all that exist, for building the filter itself.
 */
export interface Matrix {
  variants: VariantKey[];
  allVariants: VariantKey[];
  rows: MatrixRow[];
  totals: Partial<Record<VariantKey, MatrixTotals>>;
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
  /** Backend for older local-model entries that name none (see `entryVariantKey`). */
  legacy: LocalBackend,
  /**
   * Show only these variants, and only the clips that have a (non-skipped) run of every one of them, so the
   * totals compare the same clips. Variants that no clip has are ignored; none left means no filter.
   */
  only: readonly VariantKey[] = [],
): Matrix {
  // Latest non-warmup entry per clip and variant (later entries win), as in rowsForClip.
  const latest = new Map<string, Map<VariantKey, LogEntry>>();
  for (const { entry } of entries) {
    if (entry.run.warmup) continue;
    let byVariant = latest.get(entry.clipId);
    if (!byVariant) {
      byVariant = new Map();
      latest.set(entry.clipId, byVariant);
    }
    byVariant.set(entryVariantKey(entry, legacy), entry);
  }

  const present = new Set<VariantKey>();
  for (const c of clips) {
    for (const m of c.models) present.add(m);
    for (const [m, e] of latest.get(c.id) ?? []) if (!isSkippedRun(e)) present.add(m);
  }
  const allVariants = sortVariants(present);
  const chosen = allVariants.filter((v) => only.includes(v));
  const variants = chosen.length > 0 ? chosen : allVariants;

  const rows: MatrixRow[] = [...clips]
    .sort((a, b) => b.index - a.index)
    .map((clip) => {
      const cells: Partial<Record<VariantKey, MatrixCell>> = {};
      for (const [variant, entry] of latest.get(clip.id) ?? []) {
        const error = entry.error !== null && !isSkippedRun(entry);
        cells[variant] = {
          entry,
          value: entry.error === null ? pick(entry, metric) : null,
          error,
          empty: entry.error === null && entry.output.suspectEmpty,
        };
      }
      return { clip, cells };
    })
    .filter((row) => chosen.every((v) => {
      const cell = row.cells[v];
      return cell !== undefined && !isSkippedRun(cell.entry);
    }));

  const totals: Partial<Record<VariantKey, MatrixTotals>> = {};
  for (const variant of variants) {
    let runs = 0;
    let errors = 0;
    const values: number[] = [];
    for (const row of rows) {
      const cell = row.cells[variant];
      if (!cell || isSkippedRun(cell.entry)) continue;
      runs++;
      if (cell.error) errors++;
      else if (cell.value !== null) values.push(cell.value);
    }
    totals[variant] = {
      runs,
      errors,
      mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      median: median(values),
      worst: values.length ? Math.max(...values) : null,
    };
  }
  return { variants, allVariants, rows, totals };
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
