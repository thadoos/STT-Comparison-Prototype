import { strToU8, zipSync, type Zippable } from "fflate";
import type { Clip } from "../types";
import { clipFileName, withWerPunct } from "./entry";
import type { LogEntry } from "./schema";

/** Dotted leaf paths of LogEntry in schema order. `events` and `backendDetail.dtype` are JSON cells. */
export const CSV_COLUMNS: readonly string[] = [
  "schemaVersion",
  "sessionId",
  "clipId",
  "source",
  "tags.condition",
  "tags.type",
  "tags.note",
  "engine",
  "family",
  "model",
  "backend",
  "backendDetail.backendPreference",
  "backendDetail.dtype",
  "backendDetail.threads",
  "backendDetail.crossOriginIsolated",
  "backendDetail.processing",
  "mode",
  "device.userAgent",
  "device.platform",
  "device.memoryGb",
  "device.cores",
  "device.webgpu",
  "device.gpuAdapter",
  "device.storagePersisted",
  "capture.echoCancellation",
  "capture.noiseSuppression",
  "capture.autoGainControl",
  "capture.sampleRate",
  "capture.nativeSampleRate",
  "audio.durationMs",
  "audio.peak",
  "audio.clipped",
  "audio.tooQuiet",
  "audio.file",
  "run.batchId",
  "run.order",
  "run.clipIndex",
  "run.warmup",
  "run.concurrentRecording",
  "run.timestamp",
  "referenceText",
  "events",
  "finalText",
  "timings.firstTextMs",
  "timings.processingMs",
  "timings.generateMs",
  "timings.rtf",
  "timings.modelLoadMs",
  "timings.modelLoad",
  "resources.heapStartMb",
  "resources.heapPeakMb",
  "resources.heapEndMb",
  "resources.uaMemoryStartMb",
  "resources.uaMemoryEndMb",
  "resources.longTaskCount",
  "resources.longTaskTotalMs",
  "resources.longTaskMaxMs",
  "resources.maxDriftMs",
  "resources.slowFrames",
  "resources.worstFrameMs",
  "resources.cpuPressurePeak",
  "resources.hiddenMs",
  "output.interimCount",
  "output.revisions",
  "output.confidence",
  "output.suspectEmpty",
  "accuracy.wer",
  "accuracy.werPunct",
  "accuracy.subs",
  "accuracy.dels",
  "accuracy.ins",
  "accuracy.cer",
  "accuracy.exactMatch",
  "error.kind",
  "error.message",
  "versions.app",
  "versions.transformers",
  "versions.onnxruntime",
  "versions.model",
  "versions.normaliser",
];

const JSON_COLUMNS: ReadonlySet<string> = new Set(["events", "backendDetail.dtype"]);

export function toJson(entries: LogEntry[]): string {
  return JSON.stringify(entries.map(withWerPunct), null, 2);
}

/** A clip as stored in a results file: everything but the audio. */
export type ClipRecord = Omit<Clip, "wav">;

/** The JSON export, which `parseResults` reads back. */
export interface ResultsFile {
  format: "stt-compare-results";
  version: 1;
  clips: ClipRecord[];
  entries: LogEntry[];
}

export function toResultsJson(clips: Clip[], entries: LogEntry[]): string {
  const file: ResultsFile = {
    format: "stt-compare-results",
    version: 1,
    clips: clips.map(({ wav: _wav, ...record }) => record),
    entries: entries.map(withWerPunct),
  };
  return JSON.stringify(file, null, 2);
}

function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function escapeCell(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function cell(entry: LogEntry, column: string): string {
  const v = getPath(entry, column);
  if (v === null || v === undefined) return "";
  if (JSON_COLUMNS.has(column)) return escapeCell(JSON.stringify(v));
  // Spreadsheets run text starting like this as a formula; numbers such as -5 stay as they are.
  // Checked after String(), which turns a list from a crafted import into its contents.
  const text = String(v);
  return escapeCell(typeof v !== "number" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
}

export function toCsv(entries: LogEntry[]): string {
  const rows = [CSV_COLUMNS.join(","), ...entries.map(withWerPunct).map((e) => CSV_COLUMNS.map((c) => cell(e, c)).join(","))];
  return rows.join("\r\n") + "\r\n";
}

/** Lets spreadsheet apps detect UTF-8. Added to CSV files only; `toCsv` stays BOM-free. */
export const CSV_BOM = "\uFEFF";

/** CSV file contents: the BOM followed by `toCsv`. */
export function toCsvFile(entries: LogEntry[]): string {
  return CSV_BOM + toCsv(entries);
}

export async function buildZip(entries: LogEntry[], clips: Clip[]): Promise<Blob> {
  const files: Zippable = {
    "log.json": strToU8(toJson(entries)),
    "log.csv": strToU8(toCsvFile(entries)),
  };
  for (const clip of clips) {
    if (clip.wav === null) continue;
    const name = `audio/${clipFileName(clip)}`;
    files[name] = [new Uint8Array(await clip.wav.arrayBuffer()), { level: 0 }];
  }
  const zipped = zipSync(files);
  return new Blob([zipped as BlobPart], { type: "application/zip" });
}

export function exportFilename(sessionId: string, ext: "json" | "csv" | "zip", date: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
  return `stt-compare-${sessionId.slice(0, 8)}-${stamp}.${ext}`;
}

const REVOKE_DELAY_MS = 1000;

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}
