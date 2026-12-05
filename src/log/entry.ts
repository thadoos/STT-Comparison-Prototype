import { computeAccuracy, isSuspectEmpty } from "../metrics/accuracy";
import { NORMALISER_VERSION } from "../metrics/normalise";
import { APP_VERSION, TRANSFORMERS_VERSION } from "../version";
import type { Clip, ModelId } from "../types";
import type { DeviceInfo, LogEntry } from "./schema";

export interface BuildEntryInput {
  sessionId: string;
  clip: Clip;
  model: ModelId;
  engine: "whisper-local" | "web-speech";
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
}

export function buildEntry(input: BuildEntryInput): LogEntry {
  const { clip } = input;
  const { processingMs } = input.timings;
  const rtf =
    input.mode === "live-only" || input.error !== null || processingMs === null || clip.stats.durationMs <= 0
      ? null
      : processingMs / clip.stats.durationMs;
  return {
    schemaVersion: 1,
    sessionId: input.sessionId,
    clipId: clip.id,
    source: "own",
    tags: clip.tags,
    engine: input.engine,
    model: input.model,
    backend: input.backend,
    backendDetail: input.backendDetail,
    mode: input.mode,
    device: input.device,
    capture: clip.capture,
    audio: {
      durationMs: clip.stats.durationMs,
      peak: clip.stats.peak,
      clipped: clip.stats.clipped,
      tooQuiet: clip.stats.tooQuiet,
      file: `clip-${String(clip.index).padStart(3, "0")}.wav`,
    },
    run: input.run,
    referenceText: clip.referenceText,
    events: input.events,
    finalText: input.finalText,
    timings: { ...input.timings, rtf },
    output: { ...input.output, suspectEmpty: isSuspectEmpty(input.finalText) },
    accuracy: computeAccuracy(clip.referenceText, input.finalText),
    error: input.error,
    versions: {
      app: APP_VERSION,
      transformers: TRANSFORMERS_VERSION,
      model: input.modelVersion,
      normaliser: NORMALISER_VERSION,
    },
  };
}

export function withReference(entry: LogEntry, ref: string): LogEntry {
  return { ...entry, referenceText: ref, accuracy: computeAccuracy(ref, entry.finalText) };
}
