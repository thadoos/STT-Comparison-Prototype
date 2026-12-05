import { decodeWav } from "../audio/wav";
import type { SttEvent } from "../engines/types";
import { EngineError, type TranscribeOptions, type TranscribeResult } from "../engines/whisper/whisper-engine";
import { buildEntry } from "../log/entry";
import type { DeviceInfo, LogEntry } from "../log/schema";
import { getEntry } from "../models/catalogue";
import * as db from "../store/db";
import type { InProgress } from "../store/db";
import type { Clip, ModelId, Settings } from "../types";
import { planBatch, type PendingRun } from "./order";

/** The surface of `WhisperEngine` the runner drives. */
export interface ReplayEngine {
  readonly loadedModel: ModelId | null;
  readonly backend: "webgpu" | "wasm" | null;
  readonly dtype: Record<string, string> | null;
  readonly threads: number | null;
  load(id: ModelId, onProgress?: (loaded: number, total: number) => void): Promise<{ loadMs: number }>;
  transcribe(audio: Float32Array, opts: TranscribeOptions): Promise<TranscribeResult>;
  unload(): Promise<void>;
  on(event: "interim" | "final" | "error", cb: (e: SttEvent) => void): void;
}

export interface RunnerStore {
  getClip(id: string): Promise<Clip | undefined>;
  addEntry(e: LogEntry): Promise<unknown>;
  setInProgress(m: InProgress | null): Promise<void>;
}

export interface QueueRunnerOptions {
  engine: ReplayEngine;
  sessionId: string;
  device: () => DeviceInfo;
  settings: () => Settings;
  isRecording: () => boolean;
  isCached: (id: ModelId) => Promise<boolean>;
  confirmDownload: (id: ModelId) => Promise<boolean>;
  rand?: () => number;
  /** Defaults to the IndexedDB store. */
  store?: RunnerStore;
}

export interface RunState {
  clipId: string;
  model: ModelId;
  status: "queued" | "loading" | "running" | "done" | "error";
  interimText: string;
  entry?: LogEntry;
  progress?: number;
}

type EntryError = LogEntry["error"];
type LoadInfo = { loadMs: number; modelLoad: "cold" | "cached" };

interface RunContext {
  batchId: string;
  order: number;
  clipIndex: number;
  model: ModelId;
  modelVersion: string;
  clip: Clip;
}

interface Collector {
  events: LogEntry["events"];
  state: RunState | null;
}

const WARMUP_SAMPLES = 16000;
const WARMUP_DURATION_MS = 1000;
const NO_TIMINGS: Omit<LogEntry["timings"], "rtf"> = {
  firstTextMs: null,
  processingMs: null,
  generateMs: null,
  modelLoadMs: null,
  modelLoad: "none",
};

function toEntryError(err: unknown): NonNullable<EntryError> {
  if (err instanceof EngineError) return { kind: err.kind, message: err.message };
  return { kind: "other", message: err instanceof Error ? err.message : String(err) };
}

function countRevisions(events: LogEntry["events"]): number {
  let prev: string | null = null;
  let revisions = 0;
  for (const e of events) {
    if (e.type !== "interim") continue;
    const text = e.text ?? "";
    if (prev !== null && !text.startsWith(prev)) revisions++;
    prev = text;
  }
  return revisions;
}

/**
 * Runs queued clips through local replay models, model by model (spec section 11).
 * Each batch takes every pending run; runs enqueued during a batch wait for the next one.
 */
export class QueueRunner {
  private readonly opts: QueueRunnerOptions;
  private readonly store: RunnerStore;
  private readonly rand: () => number;
  private readonly pending = new Map<string, PendingRun>();
  /** Clips removed while the current batch runs. */
  private readonly cancelled = new Set<string>();
  private readonly runListeners = new Set<(s: RunState) => void>();
  private readonly idleListeners = new Set<() => void>();
  private running = false;
  /** Set after a timeout, crash or out-of-memory error: the next run reloads the model. */
  private needsReload = false;
  private current: Collector | null = null;

  constructor(opts: QueueRunnerOptions) {
    this.opts = opts;
    this.store = opts.store ?? db;
    this.rand = opts.rand ?? Math.random;
    for (const type of ["interim", "final", "error"] as const) opts.engine.on(type, (e) => this.onEngineEvent(e));
  }

  get isRunning(): boolean {
    return this.running;
  }

  on(event: "run", cb: (s: RunState) => void): void;
  on(event: "idle", cb: () => void): void;
  on(event: "run" | "idle", cb: ((s: RunState) => void) | (() => void)): void {
    if (event === "run") this.runListeners.add(cb as (s: RunState) => void);
    else this.idleListeners.add(cb as () => void);
  }

  /** Queues `clip` for each replay model in `models`. A run already pending is not added twice. */
  enqueue(clip: Clip, models: ModelId[]): void {
    for (const model of models) {
      if (getEntry(model).mode !== "replay") continue;
      const key = `${clip.id}\u0000${model}`;
      if (this.pending.has(key)) continue;
      this.pending.set(key, { clipId: clip.id, clipIndex: clip.index, model });
      this.emitRun({ clipId: clip.id, model, status: "queued", interimText: "" });
    }
  }

  /** Drops pending runs for `clipId` and skips its remaining runs in the current batch. */
  remove(clipId: string): void {
    for (const [key, run] of this.pending) if (run.clipId === clipId) this.pending.delete(key);
    if (this.running) this.cancelled.add(clipId);
  }

  /** Starts processing batches until nothing is pending. Does nothing if already running. */
  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  private async loop(): Promise<void> {
    try {
      while (this.pending.size > 0) {
        const batch = [...this.pending.values()];
        this.pending.clear();
        this.cancelled.clear();
        await this.runBatch(batch);
      }
    } catch (err) {
      console.error("Queue runner stopped", err);
    } finally {
      this.running = false;
      this.cancelled.clear();
      for (const cb of this.idleListeners) cb();
    }
  }

  private async runBatch(batch: PendingRun[]): Promise<void> {
    const batchId = crypto.randomUUID();
    const plan = planBatch(batch, this.opts.engine.loadedModel, this.rand);
    for (const [order, { model, clipIds }] of plan.entries()) {
      await this.runModel(batchId, order, model, clipIds);
    }
    if (this.opts.settings().unloadAfterBatch) {
      try {
        await this.opts.engine.unload();
        this.needsReload = false;
      } catch (err) {
        console.warn("Unload after batch failed", err);
        this.needsReload = true;
      }
    }
  }

  private async runModel(batchId: string, order: number, model: ModelId, clipIds: string[]): Promise<void> {
    const { engine } = this.opts;
    const cat = getEntry(model);
    const modelVersion = `${cat.repo ?? ""}@${cat.revision ?? ""}`;

    if (engine.loadedModel !== model || this.needsReload) {
      const cached = await this.opts.isCached(model);
      if (!cached && !(await this.opts.confirmDownload(model))) {
        await this.failRemaining(batchId, order, model, modelVersion, clipIds, 0, {
          kind: "other",
          message: "Download declined",
        });
        return;
      }
    }

    for (const [clipIndex, clipId] of clipIds.entries()) {
      if (this.cancelled.has(clipId)) continue;
      const clip = await this.store.getClip(clipId);
      if (!clip) continue;
      const ctx: RunContext = { batchId, order, clipIndex, model, modelVersion, clip };

      let load: LoadInfo | null = null;
      if (engine.loadedModel !== model || this.needsReload) {
        try {
          load = await this.loadModel(model, clipIds.slice(clipIndex));
        } catch (err) {
          await this.failRemaining(batchId, order, model, modelVersion, clipIds, clipIndex, toEntryError(err));
          return;
        }
        await this.warmUp(ctx);
      }
      await this.measuredRun(ctx, load);
    }
  }

  private async loadModel(model: ModelId, clipIds: string[]): Promise<LoadInfo> {
    const { engine } = this.opts;
    const emitProgress = (progress: number) => {
      for (const clipId of clipIds) {
        if (!this.cancelled.has(clipId)) this.emitRun({ clipId, model, status: "loading", interimText: "", progress });
      }
    };
    const cached = await this.opts.isCached(model);
    emitProgress(0);
    // `load` of the already loaded id is a no-op, so a forced reload disposes first.
    // Loading a different model disposes the current one inside the engine.
    if (this.needsReload && engine.loadedModel !== null) {
      try {
        await engine.unload();
      } catch (err) {
        console.warn("Unload before reload failed", err);
      }
    }
    this.needsReload = false;
    const { loadMs } = await engine.load(model, (loaded, total) => {
      emitProgress(total > 0 ? Math.min(1, loaded / total) : 0);
    });
    return { loadMs, modelLoad: cached ? "cached" : "cold" };
  }

  /** One discarded transcription of 1 s of silence after each load, logged with `run.warmup: true`. */
  private async warmUp(ctx: RunContext): Promise<void> {
    const settings = this.opts.settings();
    const timeoutMs = Math.max(settings.timeoutMinMs, settings.timeoutMultiplier * WARMUP_DURATION_MS);
    const timestamp = new Date().toISOString();
    const recordingAtStart = this.opts.isRecording();
    const collector: Collector = { events: [], state: null };
    this.current = collector;
    let result: TranscribeResult | null = null;
    let error: EntryError = null;
    try {
      result = await this.opts.engine.transcribe(new Float32Array(WARMUP_SAMPLES), {
        durationMs: WARMUP_DURATION_MS,
        timeoutMs,
      });
    } catch (err) {
      error = this.handleRunError(err);
    } finally {
      this.current = null;
    }
    const entry = this.entry(ctx, {
      warmup: true,
      timestamp,
      concurrentRecording: recordingAtStart || this.opts.isRecording(),
      events: collector.events,
      result,
      load: null,
      error,
    });
    await this.store.addEntry(entry);
  }

  private async measuredRun(ctx: RunContext, load: LoadInfo | null): Promise<void> {
    const { engine } = this.opts;
    const { clip, model } = ctx;
    const settings = this.opts.settings();
    const durationMs = clip.stats.durationMs;
    const timeoutMs = Math.max(settings.timeoutMinMs, settings.timeoutMultiplier * durationMs);
    const timestamp = new Date().toISOString();
    const state: RunState = { clipId: clip.id, model, status: "running", interimText: "" };
    this.emitRun(state);
    const recordingAtStart = this.opts.isRecording();
    await this.store.setInProgress({
      sessionId: this.opts.sessionId,
      clipId: clip.id,
      model,
      batchId: ctx.batchId,
      order: ctx.order,
      clipIndex: ctx.clipIndex,
      backend: engine.backend ?? "wasm",
      startedAt: timestamp,
      revision: ctx.modelVersion,
    });
    const collector: Collector = { events: [], state };
    this.current = collector;
    let result: TranscribeResult | null = null;
    let error: EntryError = null;
    try {
      const { pcm } = decodeWav(await clip.wav.arrayBuffer());
      result = await engine.transcribe(pcm, { durationMs, timeoutMs });
    } catch (err) {
      error = this.handleRunError(err);
    } finally {
      this.current = null;
    }
    const entry = this.entry(ctx, {
      warmup: false,
      timestamp,
      concurrentRecording: recordingAtStart || this.opts.isRecording(),
      events: collector.events,
      result,
      load,
      error,
    });
    await this.store.addEntry(entry);
    await this.store.setInProgress(null);
    this.emitRun({ ...state, status: error ? "error" : "done", entry });
  }

  private handleRunError(err: unknown): NonNullable<EntryError> {
    const error = toEntryError(err);
    if (error.kind === "timeout" || error.kind === "crash" || error.kind === "oom") this.needsReload = true;
    return error;
  }

  /** Logs `error` for every remaining clip of `model` from `from` on (download declined or load failed). */
  private async failRemaining(
    batchId: string,
    order: number,
    model: ModelId,
    modelVersion: string,
    clipIds: string[],
    from: number,
    error: NonNullable<EntryError>,
  ): Promise<void> {
    for (const [clipIndex, clipId] of clipIds.entries()) {
      if (clipIndex < from || this.cancelled.has(clipId)) continue;
      const clip = await this.store.getClip(clipId);
      if (!clip) continue;
      const entry = this.entry(
        { batchId, order, clipIndex, model, modelVersion, clip },
        {
          warmup: false,
          timestamp: new Date().toISOString(),
          concurrentRecording: this.opts.isRecording(),
          events: [],
          result: null,
          load: null,
          error,
          notLoaded: true,
        },
      );
      await this.store.addEntry(entry);
      this.emitRun({ clipId, model, status: "error", interimText: "", entry });
    }
  }

  private entry(
    ctx: RunContext,
    r: {
      warmup: boolean;
      timestamp: string;
      concurrentRecording: boolean;
      events: LogEntry["events"];
      result: TranscribeResult | null;
      load: LoadInfo | null;
      error: EntryError;
      notLoaded?: boolean;
    },
  ): LogEntry {
    const { engine } = this.opts;
    const { result } = r;
    return buildEntry({
      sessionId: this.opts.sessionId,
      clip: ctx.clip,
      model: ctx.model,
      engine: "whisper-local",
      backend: r.notLoaded ? "n/a" : (engine.backend ?? "n/a"),
      backendDetail: {
        dtype: r.notLoaded ? null : engine.dtype,
        threads: r.notLoaded ? null : engine.threads,
        crossOriginIsolated: globalThis.crossOriginIsolated === true,
        processing: null,
      },
      mode: "replay",
      device: this.opts.device(),
      run: {
        batchId: ctx.batchId,
        order: ctx.order,
        clipIndex: ctx.clipIndex,
        warmup: r.warmup,
        concurrentRecording: r.concurrentRecording,
        timestamp: r.timestamp,
      },
      events: r.events,
      finalText: result?.text ?? "",
      timings: {
        ...NO_TIMINGS,
        ...(result
          ? { firstTextMs: result.firstTextMs, processingMs: result.processingMs, generateMs: result.generateMs }
          : {}),
        ...(r.load ? { modelLoadMs: r.load.loadMs, modelLoad: r.load.modelLoad } : {}),
      },
      output: {
        interimCount: r.events.filter((e) => e.type === "interim").length,
        revisions: countRevisions(r.events),
        confidence: null,
        suspectEmpty: false,
      },
      error: r.error,
      modelVersion: ctx.modelVersion,
    });
  }

  private onEngineEvent(e: SttEvent): void {
    const c = this.current;
    if (!c || e.type === "status") return;
    c.events.push(e.text === undefined ? { type: e.type, tMs: e.tMs } : { type: e.type, tMs: e.tMs, text: e.text });
    if (e.type === "interim" && c.state) {
      c.state.interimText = e.text ?? "";
      this.emitRun(c.state);
    }
  }

  private emitRun(s: RunState): void {
    for (const cb of this.runListeners) cb({ ...s });
  }
}
