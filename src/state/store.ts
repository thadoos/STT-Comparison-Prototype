import { legacyBackend } from "../device/backends";
import type { DetectedBackend } from "../device/device-info";
import type { DeviceInfo, LogEntry } from "../log/schema";
import type { RunState } from "../queue/runner";
import type { Clip, Settings, VariantKey, LocalBackend, LocalVariantKey } from "../types";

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
  /** Waiting in the download queue behind another download. */
  queued: boolean;
}

export interface AppState {
  sessionId: string;
  settings: Settings;
  device: DeviceInfo | null;
  /** What the browser and device offer (WebGPU availability, shader-f16); null until detected. */
  backendDetected: DetectedBackend | null;
  clips: Clip[];
  /** Keyed by `runKey(clipId, variant)`. */
  runs: Record<string, RunState>;
  entries: { key: number; entry: LogEntry }[];
  recording: boolean;
  level: number;
  elapsedMs: number;
  /** Download state per local variant: each backend needs its own files. */
  modelStates: Record<LocalVariantKey, ModelState>;
  /** True once the cache has been checked, so "not downloaded" is known rather than assumed. */
  modelStatesReady: boolean;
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
  /** True from the start of a Live session until it has released the microphone and the engine. */
  liveActive: boolean;
  /** The model chosen on the Live page (session only; not a setting). */
  liveModel: VariantKey | null;
  /** Variants the Compare table is limited to (session only); empty shows every variant. */
  compareFilter: VariantKey[];
  /** Read-from-script recording: when on, a recording's reference text is the sentence shown. */
  script: { on: boolean; sentence: string };
}

export function runKey(clipId: string, variant: VariantKey): string {
  return `${clipId}:${variant}`;
}

/** Backend for stored data that names a model without one (see `legacyBackend`). */
export function legacyOf(s: Pick<AppState, "backendDetected">): LocalBackend {
  return legacyBackend(s.backendDetected);
}
