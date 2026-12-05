export interface SttEvent {
  type: "interim" | "final" | "error" | "status";
  text?: string;
  /** Milliseconds since the run started (performance.now based). */
  tMs: number;
  meta?: object;
}

export interface SttEngine {
  /** e.g. "whisper-local", "web-speech" */
  id: string;
  label: string;
  /** Replay engines accept saved audio. */
  mode: "replay" | "live-only";
  /** Load the model, check support. */
  init(opts?: object): Promise<void>;
  /** Replay engines. */
  transcribe?(audio: Float32Array, opts?: object): Promise<unknown>;
  /** Live-only engines. */
  start?(): Promise<void>;
  /** Live-only engines resolve with their gathered result. */
  stop(): Promise<unknown>;
  on(event: "interim" | "final" | "error" | "status", cb: (e: SttEvent) => void): void;
  dispose(): void;
}
