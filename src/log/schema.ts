import type { Accuracy } from "../metrics/accuracy";
import type { AppliedCapture, BackendPreference, ClipTags, ModelId } from "../types";

export interface DeviceInfo {
  userAgent: string;
  platform: string;
  memoryGb: number | null;
  cores: number | null;
  webgpu: boolean;
  gpuAdapter: string | null;
  storagePersisted: boolean;
}

export interface LogEntry {
  schemaVersion: 1;
  sessionId: string;
  clipId: string;
  source: "own";
  tags: ClipTags;
  engine: "whisper-local" | "web-speech";
  model: ModelId;
  backend: "webgpu" | "wasm" | "n/a";
  backendDetail: {
    dtype: Record<string, string> | null;
    threads: number | null;
    crossOriginIsolated: boolean;
    processing: "on-device" | "cloud" | "unknown" | null;
    /** The tester's backend setting for local models; absent for Web Speech and on older entries. */
    backendPreference?: BackendPreference;
  };
  mode: "replay" | "live-only";
  device: DeviceInfo;
  capture: AppliedCapture;
  audio: { durationMs: number; peak: number; clipped: boolean; tooQuiet: boolean; file: string };
  run: {
    batchId: string | null;
    order: number | null;
    clipIndex: number | null;
    warmup: boolean;
    concurrentRecording: boolean;
    timestamp: string;
  };
  referenceText: string;
  events: { type: "interim" | "final" | "error" | "status"; tMs: number; text?: string }[];
  finalText: string;
  timings: {
    firstTextMs: number | null;
    processingMs: number | null;
    generateMs: number | null;
    rtf: number | null;
    modelLoadMs: number | null;
    modelLoad: "cold" | "cached" | "none";
  };
  output: { interimCount: number; revisions: number; confidence: number | null; suspectEmpty: boolean };
  accuracy: Accuracy;
  error: null | { kind: "crash" | "oom" | "timeout" | "unsupported" | "other"; message: string };
  versions: { app: string; transformers: string; onnxruntime: string; model: string; normaliser: string };
}

/** Error message of runs whose model download the tester declined: not a model failure. */
export const DOWNLOAD_DECLINED = "Download declined";

export function isDownloadDeclined(e: Pick<LogEntry, "error">): boolean {
  return e.error?.kind === "other" && e.error.message === DOWNLOAD_DECLINED;
}

const CONDITIONS: readonly string[] = ["normal", "simulated-mild", "simulated-moderate", "simulated-severe", "noisy"];
const CLIP_TYPES: readonly string[] = ["command", "sentence", "free-speech"];

export function isValidTags(t: unknown): t is ClipTags {
  if (typeof t !== "object" || t === null) return false;
  const o = t as Record<string, unknown>;
  return (
    typeof o.condition === "string" &&
    CONDITIONS.includes(o.condition) &&
    typeof o.type === "string" &&
    CLIP_TYPES.includes(o.type) &&
    typeof o.note === "string"
  );
}
