export type ModelId =
  | "whisper-tiny.en"
  | "whisper-base.en"
  | "whisper-small.en"
  | "whisper-medium.en"
  | "whisper-large-v3-turbo"
  | "web-speech";
export const MODEL_IDS: readonly ModelId[] = [
  "whisper-tiny.en",
  "whisper-base.en",
  "whisper-small.en",
  "whisper-medium.en",
  "whisper-large-v3-turbo",
  "web-speech",
];
/** Local Whisper models: every catalogue model except Web Speech. */
export type WhisperModelId = Exclude<ModelId, "web-speech">;
/** The two backends a Whisper model can run on. Each needs its own model files. */
export type WhisperBackend = "webgpu" | "wasm";
export const WHISPER_BACKENDS: readonly WhisperBackend[] = ["webgpu", "wasm"];
/** A Whisper model on one backend, e.g. `whisper-tiny.en@wasm`. */
export type WhisperVariantKey = `${WhisperModelId}@${WhisperBackend}`;
/**
 * A run target: a Whisper model on one backend, or Web Speech (no backend). Used wherever model
 * identity matters for selection, scheduling and result grouping.
 */
export type VariantKey = WhisperVariantKey | "web-speech";
export type Condition = "normal" | "simulated-mild" | "simulated-moderate" | "simulated-severe" | "noisy";
export type ClipType = "command" | "sentence" | "free-speech";
export interface ClipTags { condition: Condition; type: ClipType; note: string }
export type ConstraintChoice = "default" | "on" | "off";
export interface CaptureSettings {
  echoCancellation: ConstraintChoice;
  noiseSuppression: ConstraintChoice;
  autoGainControl: ConstraintChoice;
}
export interface AppliedCapture {
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  sampleRate: 16000;
  nativeSampleRate: number;
}
export interface AudioStats { durationMs: number; peak: number; rmsDbfs: number; clipped: boolean; tooQuiet: boolean }
export interface Clip {
  id: string;
  sessionId: string;
  index: number;
  createdAt: string;
  wav: Blob;
  stats: AudioStats;
  capture: AppliedCapture;
  referenceText: string;
  tags: ClipTags;
  /** Run targets chosen when the clip was recorded. Clips stored before variants hold bare ModelIds until migrated on load. */
  models: VariantKey[];
}
export interface Settings {
  capture: CaptureSettings;
  /** Run targets for the next recording. Only downloaded variants (and Web Speech) stay selected. */
  selectedModels: VariantKey[];
  unloadAfterBatch: boolean;
  timeoutMinMs: number;
  timeoutMultiplier: number;
  webSpeechLang: string;
}

export const DEFAULT_SETTINGS: Settings = {
  capture: { echoCancellation: "default", noiseSuppression: "default", autoGainControl: "default" },
  selectedModels: [],
  unloadAfterBatch: false,
  timeoutMinMs: 60000,
  timeoutMultiplier: 30,
  webSpeechLang: "en-GB",
};

export const DEFAULT_TAGS: ClipTags = { condition: "normal", type: "command", note: "" };
