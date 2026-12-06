import { backendUnavailableReason } from "../../device/backends";
import { detectBackend, wasmThreads, type DetectedBackend } from "../../device/device-info";
import { CLIP_TOO_LONG, type LogEntry } from "../../log/schema";
import { getEntry, selectDtype } from "../../models/catalogue";
import { getFamily, type ModelFamily } from "../../models/families";
import { variantKey, type LocalVariant } from "../../models/variant";
import type { ModelId, LocalVariantKey } from "../../types";
import type { SttEngine, SttEvent } from "../types";
import { OOM_PATTERN, type MainToWorker, type LocalDevice, type WorkerToMain } from "./protocol";

export type EngineErrorKind = NonNullable<LogEntry["error"]>["kind"];

export class EngineError extends Error {
  readonly kind: EngineErrorKind;
  constructor(kind: EngineErrorKind, message: string) {
    super(message);
    this.name = "EngineError";
    this.kind = kind;
  }
}

export interface LocalInitOptions {
  variant: LocalVariant;
  onProgress?: (loaded: number, total: number) => void;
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

export class LocalEngine implements SttEngine {
  readonly id = "local";
  readonly label = "Local models";
  readonly mode = "replay" as const;

  loadedModel: ModelId | null = null;
  backend: LocalDevice | null = null;
  dtype: Record<string, string> | null = null;
  /** Configured WASM threads; null on WebGPU. */
  threads: number | null = null;

  private worker: Worker | null = null;
  /** Which worker `request()` spawns when none is running; set by `load()` from the model family. */
  private runtime: ModelFamily["runtime"] = "transformers";
  private nextReqId = 1;
  private pending: Pending | null = null;
  private busy = false;
  private detected: DetectedBackend | null = null;
  private readonly listeners = new Map<EventType, Set<Listener>>();

  /** The loaded run target (model and backend), or null. */
  get loadedVariant(): LocalVariantKey | null {
    return this.loadedModel !== null && this.loadedModel !== "web-speech" && this.backend !== null
      ? variantKey(this.loadedModel, this.backend)
      : null;
  }

  async init(opts?: LocalInitOptions): Promise<void> {
    if (!opts?.variant) throw new Error("LocalEngine.init requires a variant");
    await this.load(opts.variant, opts.onProgress);
  }

  /**
   * Loads the variant (a model on the backend it names), disposing any other loaded model first.
   * `loadMs` is measured inside the worker (pipeline creation: download or cache read plus session
   * creation) and excludes worker boot. Resolves `{ loadMs: 0 }` when that variant is already
   * loaded; the same model on the other backend is a different variant and is loaded again.
   * WebGPU never falls back to WASM: when it is unavailable this rejects with an "unsupported"
   * EngineError and leaves no model loaded.
   */
  async load(variant: LocalVariant, onProgress?: (loaded: number, total: number) => void): Promise<{ loadMs: number }> {
    return this.exclusive(async () => {
      const { model: id, backend: device } = variant;
      const entry = getEntry(id);
      if (entry.engine !== "local" || !entry.family || !entry.repo || !entry.revision) {
        throw new Error(`Not a local model: ${id}`);
      }
      this.detected ??= await detectBackend();
      const unavailable = backendUnavailableReason(this.detected, device);
      if (unavailable !== null) {
        await this.disposeModel();
        throw new EngineError("unsupported", unavailable);
      }
      if (this.loadedModel === id && this.backend === device) return { loadMs: 0 };
      const dtype = selectDtype(id, device, this.detected.hasShaderF16);
      const threads = device === "wasm" ? Math.min(wasmThreads(), getFamily(entry.family).maxWasmThreads ?? Infinity) : null;
      const files = new Map<string, { loaded: number; total: number }>();
      // WASM memory never shrinks: every load runs in a fresh worker (spawned lazily by request()).
      this.terminateWorker();
      this.clearModel();
      this.runtime = getFamily(entry.family).runtime;
      const { loadMs } = await this.request<{ loadMs: number }>(
        {
          type: "load",
          reqId: this.nextReqId++,
          modelId: id,
          family: entry.family,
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
      const entry = getEntry(model);
      if (!entry.family) throw new EngineError("other", `Model has no family: ${model}`);
      const family = getFamily(entry.family);
      if (family.maxClipMs !== undefined && durationMs > family.maxClipMs) {
        throw new EngineError("other", `${CLIP_TOO_LONG}: longer than the ${family.label} limit of ${family.maxClipMs / 1000} s`);
      }
      const options = family.generateOptions(entry, durationMs);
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
    // Terminating the worker is the only way to release WASM linear memory.
    this.terminateWorker();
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
    if (this.busy) throw new EngineError("other", "LocalEngine is busy: only one request may run at a time");
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }

  private spawn(): Worker {
    const worker =
      this.runtime === "parakeet"
        ? new Worker(new URL("../parakeet/parakeet.worker.ts", import.meta.url), { type: "module" })
        : new Worker(new URL("./local.worker.ts", import.meta.url), { type: "module" });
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
    this.terminateWorker();
    this.clearModel();
    this.failPending(err);
  }

  private terminateWorker(): void {
    this.worker?.terminate();
    this.worker = null;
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
            // Device loss or allocation failure can leave the runtime unusable, and a failed load
            // may have left grown WASM memory behind: drop the worker so the next load starts fresh.
            if (m.kind === "oom" || msg.type === "load") this.resetWorker(err);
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
