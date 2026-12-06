import { isSkippedRun, type LogEntry } from "../log/schema";
import { entryVariantKey, VARIANT_KEYS } from "../models/variant";
import type { LocalBackend, VariantKey } from "../types";
import type { PressureLevel, ResourceUsage } from "./resource-probe";

/** What one variant cost the page, across its measured runs. */
export interface ResourceSummaryRow {
  variant: VariantKey;
  /** Runs with measurements. */
  runs: number;
  /** Of those, runs with the tab visible throughout: only these count towards the lag figures. */
  lagRuns: number;
  /** Mean of each run's peak JS heap, MB. */
  heapPeakMb: number | null;
  /** Mean of each run's heap at the end minus at the start, MB. */
  heapGrowthMb: number | null;
  /** The worst timer delay of any run, ms. */
  worstFreezeMs: number | null;
  /** Mean total long-task time per run, ms. */
  meanLongTaskMs: number | null;
  meanSlowFrames: number | null;
  cpuPressurePeak: PressureLevel | null;
}

const PRESSURE: readonly PressureLevel[] = ["nominal", "fair", "serious", "critical"];

const present = (xs: (number | null)[]): number[] => xs.filter((v): v is number => v !== null);
const mean = (xs: number[]): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
const round1 = (n: number): number => Math.round(n * 10) / 10;
const meanOf = (xs: (number | null)[]): number | null => {
  const m = mean(present(xs));
  return m === null ? null : round1(m);
};

/**
 * One row per variant that has measured runs, in display order. Warm-ups, runs that overlapped a
 * recording, skipped and failed runs are left out. `only` limits the rows to those variants.
 */
export function summariseResources(entries: LogEntry[], legacy: LocalBackend, only: VariantKey[] = []): ResourceSummaryRow[] {
  const groups = new Map<VariantKey, ResourceUsage[]>();
  for (const e of entries) {
    if (!e.resources || e.run.warmup || e.run.concurrentRecording || isSkippedRun(e) || e.error !== null) continue;
    const key = entryVariantKey(e, legacy);
    if (only.length > 0 && !only.includes(key)) continue;
    const g = groups.get(key);
    if (g) g.push(e.resources);
    else groups.set(key, [e.resources]);
  }
  return VARIANT_KEYS.flatMap((variant) => {
    const all = groups.get(variant);
    if (!all) return [];
    const visible = all.filter((r) => r.hiddenMs === 0);
    const worst = present(visible.map((r) => r.maxDriftMs));
    const pressure = all.flatMap((r) => (r.cpuPressurePeak ? [PRESSURE.indexOf(r.cpuPressurePeak)] : []));
    return [
      {
        variant,
        runs: all.length,
        lagRuns: visible.length,
        heapPeakMb: meanOf(all.map((r) => r.heapPeakMb)),
        heapGrowthMb: meanOf(all.map((r) => (r.heapStartMb !== null && r.heapEndMb !== null ? r.heapEndMb - r.heapStartMb : null))),
        worstFreezeMs: worst.length === 0 ? null : round1(Math.max(...worst)),
        meanLongTaskMs: meanOf(visible.map((r) => r.longTaskTotalMs)),
        meanSlowFrames: meanOf(visible.map((r) => r.slowFrames)),
        cpuPressurePeak: pressure.length === 0 ? null : (PRESSURE[Math.max(...pressure)] ?? null),
      },
    ];
  });
}

const fmt = (n: number): string => String(round1(n));

/** One line describing a run's measurements, leaving out what was not measured. */
export function resourceLine(r: ResourceUsage): string {
  const parts: string[] = [];
  if (r.heapStartMb !== null && r.heapEndMb !== null) {
    parts.push(`Heap ${fmt(r.heapStartMb)} to ${fmt(r.heapEndMb)} MB${r.heapPeakMb !== null ? ` (peak ${fmt(r.heapPeakMb)})` : ""}`);
  } else if (r.heapPeakMb !== null) {
    parts.push(`Heap peak ${fmt(r.heapPeakMb)} MB`);
  }
  if (r.uaMemoryStartMb !== null && r.uaMemoryEndMb !== null) {
    parts.push(`Page and workers ${fmt(r.uaMemoryStartMb)} to ${fmt(r.uaMemoryEndMb)} MB`);
  }
  if (r.maxDriftMs !== null) parts.push(`worst freeze ${fmt(r.maxDriftMs)} ms`);
  if (r.longTaskCount !== null) {
    parts.push(
      r.longTaskCount === 0
        ? "no long tasks"
        : `${r.longTaskCount} long ${r.longTaskCount === 1 ? "task" : "tasks"}, ${fmt(r.longTaskTotalMs ?? 0)} ms`,
    );
  }
  if (r.slowFrames !== null && r.slowFrames > 0) parts.push(`${r.slowFrames} slow ${r.slowFrames === 1 ? "frame" : "frames"}`);
  if (r.cpuPressurePeak !== null) parts.push(`CPU pressure ${r.cpuPressurePeak}`);
  if (r.hiddenMs > 0) parts.push(`tab hidden ${fmt(r.hiddenMs / 1000)} s, lag unreliable`);
  const line = parts.join(" · ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
