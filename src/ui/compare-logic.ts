import type { LogEntry } from "../log/schema";
import { formatMetric, metricTone, type MatrixCell, type MatrixMetric, type MatrixTotals } from "../metrics/matrix";
import type { ModelId } from "../types";

/**
 * Models with the lowest mean (ties allowed). Empty unless at least two models have a mean,
 * since a "best" of one is not a comparison. Only for metrics where lower is better.
 */
export function bestModels(models: ModelId[], totals: Partial<Record<ModelId, MatrixTotals>>): ModelId[] {
  const means = models.flatMap((m) => {
    const mean = totals[m]?.mean;
    return mean === null || mean === undefined ? [] : [{ model: m, mean }];
  });
  if (means.length < 2) return [];
  const lowest = Math.min(...means.map((x) => x.mean));
  return means.filter((x) => x.mean === lowest).map((x) => x.model);
}

export interface CellView {
  text: string;
  tone: "good" | "ok" | "bad" | "none";
  kind: "value" | "error" | "empty" | "none" | "waiting";
}

/** What a matrix cell shows. `waiting` is true for a replay model that is part of the clip but has no entry yet. */
export function cellView(metric: MatrixMetric, cell: MatrixCell | undefined, waiting: boolean): CellView {
  if (!cell) return waiting ? { text: "Waiting", tone: "none", kind: "waiting" } : { text: "-", tone: "none", kind: "none" };
  if (cell.error) return { text: "Error", tone: "none", kind: "error" };
  if (cell.empty) return { text: "Empty", tone: "none", kind: "empty" };
  if (cell.value === null) return { text: "-", tone: "none", kind: "none" };
  return { text: formatMetric(metric, cell.value), tone: metricTone(metric, cell.value), kind: "value" };
}

/** Distinct backend labels (e.g. "WebGPU", "WASM", "Cloud") reported by a model's entries, in order of first use. */
export function backendLabels(model: ModelId, entries: LogEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (e.model !== model) continue;
    let label = "";
    if (model === "web-speech") {
      const p = e.backendDetail.processing;
      label = p === "cloud" ? "Cloud" : p === "on-device" ? "On-device" : "";
    } else if (e.backend === "webgpu") label = "WebGPU";
    else if (e.backend === "wasm") label = "WASM";
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

export function totalsText(metric: MatrixMetric, t: MatrixTotals): { stats: string; runs: string } {
  const stats = `mean ${formatMetric(metric, t.mean)}  median ${formatMetric(metric, t.median)}  worst ${formatMetric(metric, t.worst)}`;
  const runs = `${t.runs} ${t.runs === 1 ? "run" : "runs"}, ${t.errors} ${t.errors === 1 ? "error" : "errors"}`;
  return { stats, runs };
}
