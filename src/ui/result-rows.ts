import type { LogEntry } from "../log/schema";
import { getEntry } from "../models/catalogue";
import type { RunState } from "../queue/runner";
import { runKey } from "../state/store";
import { MODEL_IDS, type Clip, type ModelId } from "../types";
import { formatMs, formatPercent, h } from "./dom";
import { shortLabel } from "./model-select";

export interface RowData {
  model: ModelId;
  run: RunState | undefined;
  entry: LogEntry | undefined;
}

const ACTIVE: readonly RunState["status"][] = ["queued", "loading", "running"];

/** One row per model the clip was recorded with or has run on, in catalogue order. */
export function rowsForClip(clip: Clip, runs: Record<string, RunState>, entries: LogEntry[]): RowData[] {
  const latest = new Map<ModelId, LogEntry>();
  for (const e of entries) if (!e.run.warmup) latest.set(e.model, e);
  const models = new Set<ModelId>(clip.models);
  for (const m of latest.keys()) models.add(m);
  for (const m of MODEL_IDS) if (runs[runKey(clip.id, m)]) models.add(m);
  return MODEL_IDS.filter((m) => models.has(m)).map((model) => ({
    model,
    run: runs[runKey(clip.id, model)],
    entry: latest.get(model),
  }));
}

export function sameRows(a: RowData[], b: RowData[]): boolean {
  return a.length === b.length && a.every((r, i) => r.model === b[i]?.model && r.run === b[i]?.run && r.entry === b[i]?.entry);
}

const ERROR_TEXT: Record<NonNullable<LogEntry["error"]>["kind"], string> = {
  crash: "Interrupted: the page closed or crashed",
  oom: "Out of memory",
  timeout: "Timed out",
  unsupported: "Not supported",
  other: "Failed",
};

function backendText(row: RowData): string {
  const e = row.entry;
  if (row.model === "web-speech") {
    const p = e?.backendDetail.processing;
    return p === "on-device" ? "On-device" : p === "cloud" ? "Cloud" : "Live";
  }
  if (!e || e.backend === "n/a") return "";
  return e.backend === "webgpu" ? "WebGPU" : "WASM";
}

interface View {
  status: string;
  tone: "neutral" | "busy" | "ok" | "warn" | "error";
  transcript: string;
  interim: boolean;
  metrics: string[];
  detail: string | null;
}

function view(row: RowData): View {
  const { run, entry } = row;
  const live = row.model === "web-speech";
  if (run && ACTIVE.includes(run.status)) {
    if (run.status === "queued") return { status: "Queued", tone: "neutral", transcript: "", interim: false, metrics: [], detail: null };
    if (run.status === "loading") {
      const pct = run.progress !== undefined && run.progress > 0 ? ` ${Math.round(run.progress * 100)}%` : "";
      return { status: `Loading model${pct}`, tone: "busy", transcript: "", interim: false, metrics: [], detail: null };
    }
    return {
      status: live ? "Finalising" : "Running",
      tone: "busy",
      transcript: run.interimText,
      interim: true,
      metrics: [],
      detail: null,
    };
  }
  if (!entry) {
    return {
      status: live ? "No result" : "Not run",
      tone: "neutral",
      transcript: "",
      interim: false,
      metrics: [],
      detail: live ? null : "Use Re-run to queue this clip.",
    };
  }
  if (entry.error) {
    return {
      status: ERROR_TEXT[entry.error.kind],
      tone: "error",
      transcript: entry.finalText,
      interim: false,
      metrics: [],
      detail: entry.error.message,
    };
  }
  const t = entry.timings;
  const metrics: string[] = [];
  if (live) {
    if (t.firstTextMs !== null) metrics.push(`First text ${formatMs(t.firstTextMs)}`);
    if (t.processingMs !== null) metrics.push(`Finalised ${formatMs(t.processingMs)} after stop`);
  } else if (t.processingMs !== null) {
    metrics.push(formatMs(t.processingMs));
  }
  if (entry.accuracy.wer !== null) metrics.push(`WER ${formatPercent(entry.accuracy.wer)}`);
  const suspect = entry.output.suspectEmpty;
  return {
    status: suspect ? "Empty output" : "Done",
    tone: suspect ? "warn" : "ok",
    transcript: entry.finalText,
    interim: false,
    metrics,
    detail: null,
  };
}

export function renderRow(row: RowData): HTMLElement {
  const v = view(row);
  const label = getEntry(row.model).label;
  return h(
    "li",
    { class: "result-row" },
    h(
      "div",
      { class: "result-model" },
      h("span", { class: "result-label", title: label }, shortLabel(row.model)),
      h("span", { class: "result-backend" }, backendText(row)),
    ),
    h(
      "p",
      { class: `result-text${v.interim ? " interim" : ""}${v.transcript ? "" : " empty"}` },
      v.transcript ? `"${v.transcript}"` : "",
    ),
    h(
      "div",
      { class: "result-meta" },
      h("span", { class: `status status-${v.tone}` }, v.status),
      ...v.metrics.map((m) => h("span", { class: "metric" }, m)),
      v.detail ? h("span", { class: "result-detail" }, v.detail) : null,
    ),
  );
}
