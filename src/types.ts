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
  models: ModelId[];
}
/** Which backend local Whisper models run on: the detected one, or one forced by the tester. */
export type BackendPreference = "auto" | "webgpu" | "wasm";
export const BACKEND_PREFERENCES: readonly BackendPreference[] = ["auto", "webgpu", "wasm"];
export interface Settings {
  capture: CaptureSettings;
  selectedModels: ModelId[];
  unloadAfterBatch: boolean;
  timeoutMinMs: number;
  timeoutMultiplier: number;
  webSpeechLang: string;
  backend: BackendPreference;
}

export const DEFAULT_SETTINGS: Settings = {
  capture: { echoCancellation: "default", noiseSuppression: "default", autoGainControl: "default" },
  selectedModels: ["whisper-tiny.en", "whisper-base.en"],
  unloadAfterBatch: false,
  timeoutMinMs: 60000,
  timeoutMultiplier: 30,
  webSpeechLang: "en-GB",
  backend: "auto",
};

export const DEFAULT_TAGS: ClipTags = { condition: "normal", type: "command", note: "" };
