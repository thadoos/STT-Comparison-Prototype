import { detectBackend, wasmThreads, type DetectedBackend } from "../../device/device-info";
import { resolveBackend } from "../../device/resolve-backend";
import type { LogEntry } from "../../log/schema";
import { getEntry, selectDtype } from "../../models/catalogue";
import type { BackendPreference, ModelId } from "../../types";
import type { SttEngine, SttEvent } from "../types";
import { whisperGenerateOptions } from "./options";
import { OOM_PATTERN, type MainToWorker, type WhisperDevice, type WorkerToMain } from "./protocol";

export type EngineErrorKind = NonNullable<LogEntry["error"]>["kind"];

export class EngineError extends Error {
  readonly kind: EngineErrorKind;
  constructor(kind: EngineErrorKind, message: string) {
    super(message);
    this.name = "EngineError";
    this.kind = kind;
  }
}

export interface WhisperInitOptions {
  modelId: ModelId;
  onProgress?: (loaded: number, total: number) => void;
}

export interface WhisperEngineOptions {
  /** Defaults to "auto". Can be changed later with `setBackendPreference`. */
  backendPreference?: BackendPreference;
}

export interface TranscribeOptions {
  durationMs: number;
  timeoutMs: number;
}

export interface TranscribeResult {
  text: string;
  generateMs: number;
  processingMs: number;
  firstTextMs: number;
}

/** A model load (download included) that has not finished after this long is abandoned. */
export const LOAD_TIMEOUT_MS = 30 * 60 * 1000;

type EventType = SttEvent["type"];
type Listener = (e: SttEvent) => void;

interface Pending {
  reqId: number;
  onMessage(msg: WorkerToMain): void;
  fail(err: EngineError): void;
  timer: ReturnType<typeof setTimeout> | null;
}

export class WhisperEngine implements SttEngine {
  readonly id = "whisper-local";
  readonly label = "Whisper (local)";
  readonly mode = "replay" as const;

  loadedModel: ModelId | null = null;
  backend: WhisperDevice | null = null;
  dtype: Record<string, string> | null = null;
  /** Configured WASM threads; null on WebGPU. */
  threads: number | null = null;

  private worker: Worker | null = null;
  private nextReqId = 1;
  private pending: Pending | null = null;
  private busy = false;
  private detected: DetectedBackend | null = null;
  private preference: BackendPreference;
  private readonly listeners = new Map<EventType, Set<Listener>>();

  constructor(opts: WhisperEngineOptions = {}) {
    this.preference = opts.backendPreference ?? "auto";
  }

  get backendPreference(): BackendPreference {
    return this.preference;
  }

  /**
   * Applies from the next `load`. A model loaded on another backend stays loaded until then:
   * the caller unloads it if it must not be used meanwhile.
   */
  setBackendPreference(pref: BackendPreference): void {
    this.preference = pref;
  }

  async init(opts?: WhisperInitOptions): Promise<void> {
    if (!opts?.modelId) throw new Error("WhisperEngine.init requires a modelId");
    await this.load(opts.modelId, opts.onProgress);
  }

  /**
   * Loads `id`, disposing any other loaded model first. `loadMs` is measured inside the worker
   * (pipeline creation: download or cache read plus session creation) and excludes worker boot.
   * Resolves `{ loadMs: 0 }` when `id` is already loaded on the backend the preference now
   * selects; the same model on another backend is loaded again. A forced WebGPU that is not
   * available rejects with an "unsupported" EngineError and leaves no model loaded.
   */
  async load(id: ModelId, onProgress?: (loaded: number, total: number) => void): Promise<{ loadMs: number }> {
    return this.exclusive(async () => {
      const entry = getEntry(id);
      if (entry.engine !== "whisper-local" || !entry.repo || !entry.revision) {
        throw new Error(`Not a local Whisper model: ${id}`);
      }
      this.detected ??= await detectBackend();
      const resolved = resolveBackend(this.detected, this.preference);
      if (!resolved.ok) {
        await this.disposeModel();
        throw new EngineError("unsupported", resolved.message);
      }
      const device = resolved.backend;
      if (this.loadedModel === id && this.backend === device) return { loadMs: 0 };
      const dtype = selectDtype(id, device, this.detected.hasShaderF16);
      const threads = device === "wasm" ? wasmThreads() : null;
      const files = new Map<string, { loaded: number; total: number }>();
      // The worker disposes any loaded pipeline before loading the new one.
      this.clearModel();
      const { loadMs } = await this.request<{ loadMs: number }>(
        {
          type: "load",
          reqId: this.nextReqId++,
          modelId: id,
          repo: entry.repo,
          revision: entry.revision,
          device,
          dtype,
          numThreads: threads ?? 1,
        },
        (msg, resolve) => {
          if (msg.type === "progress") {
            files.set(msg.file, { loaded: msg.loaded, total: msg.total });
            if (onProgress) {
              let loaded = 0;
              let total = 0;
              for (const f of files.values()) {
                loaded += f.loaded;
                total += f.total;
              }
              onProgress(loaded, total);
            }
          } else if (msg.type === "loaded") {
            resolve({ loadMs: msg.loadMs });
          }
        },
        { timeoutMs: LOAD_TIMEOUT_MS, timeoutMessage: `Model did not load within ${LOAD_TIMEOUT_MS / 60000} minutes` },
      );
      this.loadedModel = id;
      this.backend = device;
      this.dtype = dtype;
      this.threads = threads;
      return { loadMs };
    });
  }

  /** The caller's array is not modified: a private copy is transferred to the worker. */
  async transcribe(audio: Float32Array, opts: TranscribeOptions): Promise<TranscribeResult> {
    return this.exclusive(async () => {
      const model = this.loadedModel;
      if (!model) throw new EngineError("other", "No model loaded");
      if (audio.length === 0) throw new EngineError("other", "Empty audio");
      const { durationMs, timeoutMs } = opts;
      const options = whisperGenerateOptions(model, durationMs);
      const copy = audio.slice();
      let firstTextMs: number | null = null;
      let t0 = 0;
      try {
        const result = await this.request<{ text: string; generateMs: number }>(
          { type: "transcribe", reqId: this.nextReqId++, audio: copy, options },
          (msg, resolve) => {
            const tMs = performance.now() - t0;
            if (msg.type === "token") {
              firstTextMs ??= tMs;
              this.emit({ type: "interim", text: msg.text, tMs });
            } else if (msg.type === "result") {
              resolve({ text: msg.text, generateMs: msg.generateMs });
            }
          },
          { timeoutMs, transfer: [copy.buffer], beforePost: () => (t0 = performance.now()) },
        );
        const processingMs = performance.now() - t0;
        this.emit({ type: "final", text: result.text, tMs: processingMs });
        return { ...result, processingMs, firstTextMs: firstTextMs ?? processingMs };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.emit({ type: "error", text: message, tMs: performance.now() - t0 });
        throw err;
      }
    });
  }

  async unload(): Promise<void> {
    return this.exclusive(() => this.disposeModel());
  }

  private async disposeModel(): Promise<void> {
    if (!this.worker) {
      this.clearModel();
      return;
    }
    await this.request<void>({ type: "dispose", reqId: this.nextReqId++ }, (msg, resolve) => {
      if (msg.type === "disposed") resolve();
    });
    this.clearModel();
  }

  /** Aborts a pending request by terminating the worker. */
  async stop(): Promise<void> {
    if (this.pending) this.resetWorker(new EngineError("other", "Stopped"));
  }

  on(event: EventType, cb: Listener): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(cb);
  }

  dispose(): void {
    this.failPending(new EngineError("other", "Disposed"));
    this.worker?.terminate();
    this.worker = null;
    this.clearModel();
    this.listeners.clear();
  }

  private emit(e: SttEvent): void {
    for (const cb of this.listeners.get(e.type) ?? []) cb(e);
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new EngineError("other", "WhisperEngine is busy: only one request may run at a time");
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  private spawn(): Worker {
    const worker = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<WorkerToMain>) => {
      if (this.pending && e.data.reqId === this.pending.reqId) this.pending.onMessage(e.data);
    };
    const onCrash = (e: Event) => {
      if (worker !== this.worker) return;
      const message = e instanceof ErrorEvent && e.message ? e.message : `Worker ${e.type}`;
      this.resetWorker(new EngineError(OOM_PATTERN.test(message) ? "oom" : "crash", message));
    };
    worker.onerror = onCrash;
    worker.onmessageerror = onCrash;
    return worker;
  }

  /**
   * Terminates the worker and fails any pending request; the loaded model is lost.
   * A fresh worker is spawned lazily by the next request, so a worker that fails at startup
   * cannot cause a respawn loop.
   */
  private resetWorker(err: EngineError): void {
    this.worker?.terminate();
    this.worker = null;
    this.clearModel();
    this.failPending(err);
  }

  private clearModel(): void {
    this.loadedModel = null;
    this.backend = null;
    this.dtype = null;
    this.threads = null;
  }

  private failPending(err: EngineError): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.fail(err);
  }

  private request<T>(
    msg: MainToWorker,
    handle: (msg: WorkerToMain, resolve: (value: T) => void) => void,
    opts: { timeoutMs?: number; timeoutMessage?: string; transfer?: Transferable[]; beforePost?: () => void } = {},
  ): Promise<T> {
    this.worker ??= this.spawn();
    const worker = this.worker;
    return new Promise<T>((resolve, reject) => {
      const settle = () => {
        if (pending.timer !== null) clearTimeout(pending.timer);
        this.pending = null;
      };
      const pending: Pending = {
        reqId: msg.reqId,
        timer: null,
        fail: reject,
        onMessage: (m) => {
          if (m.type === "error") {
            settle();
            const err = new EngineError(m.kind, m.message);
            // Device loss or allocation failure can leave the runtime unusable.
            if (m.kind === "oom") this.resetWorker(err);
            reject(err);
            return;
          }
          handle(m, (value) => {
            settle();
            resolve(value);
          });
        },
      };
      this.pending = pending;
      if (opts.timeoutMs !== undefined) {
        const timeoutMs = opts.timeoutMs;
        const message = opts.timeoutMessage ?? `No result after ${Math.round(timeoutMs)} ms`;
        pending.timer = setTimeout(() => this.resetWorker(new EngineError("timeout", message)), timeoutMs);
      }
      opts.beforePost?.();
      worker.postMessage(msg, opts.transfer ?? []);
    });
  }
}
