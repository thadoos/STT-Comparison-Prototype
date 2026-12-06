import { computeAccuracy, isSuspectEmpty, werPunctOf } from "../metrics/accuracy";
import { CATALOGUE } from "../models/catalogue";
import { NORMALISER_VERSION } from "../metrics/normalise";
import { APP_VERSION, ONNXRUNTIME_VERSION, TRANSFORMERS_VERSION } from "../version";
import type { ResourceUsage } from "../metrics/resource-probe";
import type { Clip, ModelId } from "../types";
import type { DeviceInfo, LogEntry } from "./schema";

export interface BuildEntryInput {
  sessionId: string;
  clip: Clip;
  model: ModelId;
  engine: "local" | "web-speech";
  backend: LogEntry["backend"];
  backendDetail: LogEntry["backendDetail"];
  mode: LogEntry["mode"];
  device: DeviceInfo;
  run: LogEntry["run"];
  events: LogEntry["events"];
  finalText: string;
  timings: Omit<LogEntry["timings"], "rtf">;
  output: LogEntry["output"];
  error: LogEntry["error"];
  modelVersion: string;
  /** Measured page cost of the run, when taken. */
  resources?: ResourceUsage;
  /** Overrides the clip's audio fields (warm-up entries describe the synthetic silence). */
  audio?: LogEntry["audio"];
  /** Overrides the clip's reference text (warm-up entries have none). */
  referenceText?: string;
}

/** Audio fields of warm-up entries: 1 s of silence, not the clip. */
export const WARMUP_AUDIO: LogEntry["audio"] = {
  durationMs: 1000,
  peak: 0,
  clipped: false,
  tooQuiet: true,
  file: "",
};

/** The clip's WAV name in exports: `clip-NNN-<first 8 chars of clip id>.wav`, unique across sessions. */
export function clipFileName(clip: Pick<Clip, "id" | "index">): string {
  return `clip-${String(clip.index).padStart(3, "0")}-${clip.id.slice(0, 8)}.wav`;
}

export function buildEntry(input: BuildEntryInput): LogEntry {
  const { clip } = input;
  const { processingMs } = input.timings;
  const audio: LogEntry["audio"] = input.audio ?? {
    durationMs: clip.stats.durationMs,
    peak: clip.stats.peak,
    clipped: clip.stats.clipped,
    tooQuiet: clip.stats.tooQuiet,
    file: clipFileName(clip),
  };
  const referenceText = input.referenceText ?? clip.referenceText;
  const rtf =
    input.mode === "live-only" || input.error !== null || processingMs === null || audio.durationMs <= 0
      ? null
      : processingMs / audio.durationMs;
  // An id this build does not know (an entry or marker from another build) simply has no family.
  const family = input.engine === "local" ? CATALOGUE.find((e) => e.id === input.model)?.family : undefined;
  return {
    schemaVersion: 1,
    sessionId: input.sessionId,
    clipId: clip.id,
    source: "own",
    tags: clip.tags,
    engine: input.engine,
    ...(family ? { family } : {}),
    model: input.model,
    backend: input.backend,
    backendDetail: input.backendDetail,
    mode: input.mode,
    device: input.device,
    capture: clip.capture,
    audio,
    run: input.run,
    referenceText,
    events: input.events,
    finalText: input.finalText,
    timings: { ...input.timings, rtf },
    ...(input.resources ? { resources: input.resources } : {}),
    output: { ...input.output, suspectEmpty: isSuspectEmpty(input.finalText) },
    accuracy: computeAccuracy(referenceText, input.finalText),
    error: input.error,
    versions: {
      app: APP_VERSION,
      transformers: TRANSFORMERS_VERSION,
      onnxruntime: ONNXRUNTIME_VERSION,
      model: input.modelVersion,
      normaliser: NORMALISER_VERSION,
    },
  };
}

/** Reference text and accuracy are not synced to warm-up entries: they transcribe silence, not the clip. */
export function withReference(entry: LogEntry, ref: string): LogEntry {
  if (entry.run.warmup) return entry;
  return { ...entry, referenceText: ref, accuracy: computeAccuracy(ref, entry.finalText) };
}

/**
 * Brings a stored entry in line with the clip's current reference text and tags.
 * Returns the same object when nothing changed. Warm-up entries keep their empty reference.
 */
export function syncWithClip(entry: LogEntry, clip: Clip): LogEntry {
  let e = entry;
  if (!e.run.warmup && e.referenceText !== clip.referenceText) e = withReference(e, clip.referenceText);
  if (JSON.stringify(e.tags) !== JSON.stringify(clip.tags)) e = { ...e, tags: { ...clip.tags } };
  return e;
}

/**
 * Entries stored before normaliser version "2" lack `accuracy.werPunct`. Returns the same object when present,
 * else a copy with it computed. Used on read paths (export); storage is not rewritten.
 */
export function withWerPunct(entry: LogEntry): LogEntry {
  if (entry.accuracy.werPunct !== undefined) return entry;
  return { ...entry, accuracy: { ...entry.accuracy, werPunct: werPunctOf(entry) } };
}
