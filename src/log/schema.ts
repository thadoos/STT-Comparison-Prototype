import type { Accuracy } from "../metrics/accuracy";
import type { FamilyId } from "../models/families";
import type { AppliedCapture, ClipTags, ModelId } from "../types";

/** The former global backend setting, kept only to read entries and markers written while it existed. */
export type LegacyBackendPreference = "auto" | "webgpu" | "wasm";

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
  /** "whisper-local" is the value older builds wrote for what is now "local"; it is read but never written. */
  engine: "local" | "web-speech" | "whisper-local";
  /** The model family of local runs; absent for Web Speech and on older entries. */
  family?: FamilyId;
  model: ModelId;
  backend: "webgpu" | "wasm" | "n/a";
  backendDetail: {
    dtype: Record<string, string> | null;
    threads: number | null;
    crossOriginIsolated: boolean;
    processing: "on-device" | "cloud" | "unknown" | null;
    /**
     * The former global backend setting, on entries made while it existed. New entries leave it
     * out: each run names its backend through its variant, so `backend` says it all.
     */
    backendPreference?: LegacyBackendPreference;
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

/** True for runs of local models, including entries written under the older "whisper-local" engine value. */
export function isLocalEngine(e: Pick<LogEntry, "engine">): boolean {
  return e.engine === "local" || e.engine === "whisper-local";
}

/** Error message of runs whose model download the tester declined (older entries): not a model failure. */
export const DOWNLOAD_DECLINED = "Download declined";
/** Error message of queued runs skipped because their variant's files were not downloaded: not a model failure. */
export const NOT_DOWNLOADED = "Not downloaded";

/** Runs that never started because the model was not on the device. They stay in the log but are not runs of the model. */
export function isSkippedRun(e: Pick<LogEntry, "error">): boolean {
  return e.error?.kind === "other" && (e.error.message === DOWNLOAD_DECLINED || e.error.message === NOT_DOWNLOADED);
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
