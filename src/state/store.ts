import type { DeviceInfo, LogEntry } from "../log/schema";
import type { RunState } from "../queue/runner";
import type { Clip, ModelId, Settings } from "../types";

export interface Store<S> {
  get(): S;
  set(patch: Partial<S> | ((s: S) => Partial<S>)): void;
  subscribe(cb: (s: S) => void): () => void;
}

/** A minimal observable store: shallow-merges patches and notifies every subscriber. */
export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const subscribers = new Set<(s: S) => void>();
  return {
    get: () => state,
    set(patch) {
      const p = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...p };
      for (const cb of [...subscribers]) {
        try {
          cb(state);
        } catch (err) {
          console.error("Store subscriber failed", err);
        }
      }
    },
    subscribe(cb) {
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
  };
}

/** Resolves once `pred` holds for the store's state (at once if it already does). */
export function waitUntil<S>(store: Store<S>, pred: (s: S) => boolean): Promise<void> {
  if (pred(store.get())) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe((s) => {
      if (!pred(s)) return;
      unsubscribe();
      resolve();
    });
  });
}

export interface ModelState {
  cached: boolean;
  bytes: number;
  /** Download progress 0..1 while downloading from the models panel; otherwise null. */
  downloading: number | null;
}

export interface AppState {
  sessionId: string;
  settings: Settings;
  device: DeviceInfo | null;
  backend: { backend: "webgpu" | "wasm"; reason: string; hasShaderF16: boolean; adapterInfo: string | null } | null;
  clips: Clip[];
  /** Keyed by `${clipId}:${model}`. */
  runs: Record<string, RunState>;
  entries: { key: number; entry: LogEntry }[];
  recording: boolean;
  level: number;
  elapsedMs: number;
  modelStates: Record<ModelId, ModelState>;
  storage: { usage: number; quota: number } | null;
  webSpeechSupported: boolean;
  /** Live Web Speech text for the clip being recorded. */
  liveText: string;
  /** Shown when Web Speech could not run for the current or last recording. */
  liveError: string | null;
  /** True while the recorder is starting or stopping. */
  micBusy: boolean;
  playingClipId: string | null;
  /** True while the queue runner is processing batches. */
  queueRunning: boolean;
}

export function runKey(clipId: string, model: ModelId): string {
  return `${clipId}:${model}`;
}
