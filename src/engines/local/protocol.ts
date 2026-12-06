import type { FamilyId } from "../../models/families";
import type { ModelId } from "../../types";

/** Messages identifying out-of-memory, allocation failure or WebGPU device loss. */
export const OOM_PATTERN = /out of memory|OOM|allocation|Failed to allocate|device (was )?lost|bad_alloc|memory access out of bounds/i;

const UNSUPPORTED_PATTERN = /WebGPU|WebAssembly|not supported/i;

export type LocalDevice = "webgpu" | "wasm";

/** Error kinds the worker can identify itself. Timeouts and crashes are detected on the main thread. */
export type WorkerErrorKind = "oom" | "unsupported" | "other";

export interface LoadRequest {
  type: "load";
  reqId: number;
  modelId: ModelId;
  /** Decides how partial text is streamed. */
  family: FamilyId;
  repo: string;
  revision: string;
  device: LocalDevice;
  dtype: Record<string, string>;
  numThreads: number;
}
/** `audio.buffer` is transferred. */
export interface TranscribeRequest {
  type: "transcribe";
  reqId: number;
  audio: Float32Array;
  options: Record<string, unknown>;
}
export interface DisposeRequest {
  type: "dispose";
  reqId: number;
}
export type MainToWorker = LoadRequest | TranscribeRequest | DisposeRequest;

export interface ProgressMessage {
  type: "progress";
  reqId: number;
  file: string;
  loaded: number;
  total: number;
}
export interface LoadedMessage {
  type: "loaded";
  reqId: number;
  loadMs: number;
}
/** `text` is the cumulative text decoded so far. */
export interface TokenMessage {
  type: "token";
  reqId: number;
  text: string;
}
export interface ResultMessage {
  type: "result";
  reqId: number;
  text: string;
  generateMs: number;
}
export interface ErrorMessage {
  type: "error";
  reqId: number;
  kind: WorkerErrorKind;
  message: string;
}
export interface DisposedMessage {
  type: "disposed";
  reqId: number;
}
export type WorkerToMain =
  | ProgressMessage
  | LoadedMessage
  | TokenMessage
  | ResultMessage
  | ErrorMessage
  | DisposedMessage;

/** Maps a thrown value to the error kind and message the main thread shows. */
export function classifyError(err: unknown): { kind: WorkerErrorKind; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  if (OOM_PATTERN.test(message)) return { kind: "oom", message };
  if (UNSUPPORTED_PATTERN.test(message)) return { kind: "unsupported", message };
  return { kind: "other", message };
}
