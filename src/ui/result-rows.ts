import type { LogEntry } from "../log/schema";
import { werPunctOf } from "../metrics/accuracy";
import { resourceLine } from "../metrics/resource-summary";
import { getEntry } from "../models/catalogue";
import { BACKEND_LABELS, entryVariantKey, variantOf, variantParts, variantShortLabel, VARIANT_KEYS } from "../models/variant";
import type { RunState } from "../queue/runner";
import { runKey } from "../state/store";
import type { Clip, VariantKey, LocalBackend } from "../types";
import { formatMs, formatPercent, h } from "./dom";

export interface RowData {
  /** The run target: a local model on one backend, or Web Speech. */
  variant: VariantKey;
  run: RunState | undefined;
  entry: LogEntry | undefined;
}

const ACTIVE: readonly RunState["status"][] = ["queued", "loading", "running"];

/**
 * One row per variant the clip was recorded with or has run on, in display order. `legacy`
 * assigns older local-model entries that name no backend (see `entryVariantKey`).
 */
export function rowsForClip(
  clip: Clip,
  runs: Record<string, RunState>,
  entries: LogEntry[],
  legacy: LocalBackend,
): RowData[] {
  const latest = new Map<VariantKey, LogEntry>();
  for (const e of entries) if (!e.run.warmup) latest.set(entryVariantKey(e, legacy), e);
  const variants = new Set<VariantKey>(clip.models);
  for (const v of latest.keys()) variants.add(v);
  for (const v of VARIANT_KEYS) if (runs[runKey(clip.id, v)]) variants.add(v);
  return VARIANT_KEYS.filter((v) => variants.has(v)).map((variant) => ({
    variant,
    run: runs[runKey(clip.id, variant)],
    entry: latest.get(variant),
  }));
}

export function sameRows(a: RowData[], b: RowData[]): boolean {
  return a.length === b.length && a.every((r, i) => r.variant === b[i]?.variant && r.run === b[i]?.run && r.entry === b[i]?.entry);
}

const ERROR_TEXT: Record<NonNullable<LogEntry["error"]>["kind"], string> = {
  crash: "Interrupted: the page closed or crashed",
  oom: "Out of memory",
  timeout: "Timed out",
  unsupported: "Not supported",
  other: "Failed",
};

function backendText(row: RowData): string {
  const v = variantOf(row.variant);
  if (v.backend === null) {
    const p = row.entry?.backendDetail.processing;
    return p === "on-device" ? "On-device" : p === "cloud" ? "Cloud" : "Live";
  }
  return BACKEND_LABELS[v.backend];
}

interface View {
  status: string;
  tone: "neutral" | "busy" | "ok" | "warn" | "error";
  transcript: string;
  interim: boolean;
  metrics: Metric[];
  detail: string | null;
}

interface Metric {
  label: string;
  value: string;
}

function view(row: RowData): View {
  const { run, entry } = row;
  const live = row.variant === "web-speech";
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
      detail: live ? null : "Waiting. Press Process clips to run it.",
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
  const metrics: Metric[] = [];
  if (entry.accuracy.wer !== null) {
    metrics.push({ label: "WER", value: formatPercent(entry.accuracy.wer) });
    const withPunct = werPunctOf(entry);
    if (withPunct !== null) metrics.push({ label: "WER with punctuation", value: formatPercent(withPunct) });
  }
  if (live) {
    if (t.firstTextMs !== null) metrics.push({ label: "First text", value: formatMs(t.firstTextMs) });
    if (t.processingMs !== null) metrics.push({ label: "Final after stop", value: formatMs(t.processingMs) });
  } else if (t.processingMs !== null) {
    metrics.push({ label: "Processing", value: formatMs(t.processingMs) });
  }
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

/** Short status text and tone for a compact queue chip: waiting, loading, running, done or error. */
export function chipStatus(row: RowData): { text: string; tone: View["tone"] } {
  const { run, entry } = row;
  if (run && ACTIVE.includes(run.status)) {
    const pct = run.progress !== undefined && run.progress > 0 ? ` ${Math.round(run.progress * 100)}%` : "";
    if (run.status === "queued") return { text: "Waiting", tone: "neutral" };
    if (run.status === "loading") return { text: `Loading${pct}`, tone: "busy" };
    return { text: `Running${pct}`, tone: "busy" };
  }
  if (!entry) return { text: row.variant === "web-speech" ? "No result" : "Waiting", tone: "neutral" };
  if (entry.error) return { text: "Error", tone: "error" };
  return entry.output.suspectEmpty ? { text: "Empty", tone: "warn" } : { text: "Done", tone: "ok" };
}

export interface RowContext {
  clip: Clip;
  onUseAsReference(text: string): void;
  onCopy(text: string): void;
}

function actionsFor(row: RowData, ctx: RowContext): HTMLElement | null {
  const entry = row.entry;
  if (!entry || entry.error || entry.finalText.trim() === "") return null;
  const text = entry.finalText;
  const label = variantShortLabel(row.variant);
  const isReference = ctx.clip.referenceText.trim() === text.trim();
  const useButton = h(
    "button",
    {
      type: "button",
      class: `button button-small button-quiet${isReference ? " is-reference" : ""}`,
      "aria-label": `${isReference ? "Is reference" : "Use as reference"}: ${label} result for clip ${ctx.clip.index}`,
      onclick: () => ctx.onUseAsReference(text),
    },
    isReference ? "Is reference" : "Use as reference",
  );
  useButton.disabled = isReference;
  return h(
    "div",
    { class: "result-actions" },
    useButton,
    h(
      "button",
      {
        type: "button",
        class: "button button-small button-quiet",
        "aria-label": `Copy ${label} result for clip ${ctx.clip.index}`,
        onclick: () => ctx.onCopy(text),
      },
      "Copy",
    ),
  );
}

export function renderRow(row: RowData, ctx: RowContext): HTMLElement {
  const v = view(row);
  const label = getEntry(variantOf(row.variant).model).label;
  return h(
    "li",
    { class: "result-row" },
    h(
      "div",
      { class: "result-model" },
      h("span", { class: "result-label", title: label }, variantParts(row.variant).name),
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
      v.metrics.length > 0
        ? h(
            "dl",
            { class: "result-metrics" },
            ...v.metrics.map((m) => h("div", { class: "metric" }, h("dt", null, m.label), h("dd", null, m.value))),
          )
        : null,
      v.detail ? h("span", { class: "result-detail" }, v.detail) : null,
      row.entry?.resources && !row.entry.run.warmup ? h("span", { class: "result-detail result-resources" }, resourceLine(row.entry.resources)) : null,
    ),
    actionsFor(row, ctx),
  );
}
