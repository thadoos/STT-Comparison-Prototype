import { decodeWav } from "../audio/wav";
import type { SttEvent } from "../engines/types";
import { EngineError, type TranscribeOptions, type TranscribeResult } from "../engines/local/local-engine";
import { buildEntry, WARMUP_AUDIO } from "../log/entry";
import { NOT_DOWNLOADED, type DeviceInfo, type LogEntry } from "../log/schema";
import type { ResourceProbe, ResourceUsage } from "../metrics/resource-probe";
import { getEntry } from "../models/catalogue";
import { isLocalVariantKey, localVariantOf, type LocalVariant } from "../models/variant";
import * as db from "../store/db";
import type { InProgress, RunPhase } from "../store/db";
import type { Clip, ModelId, Settings, VariantKey, LocalBackend, LocalModelId, LocalVariantKey } from "../types";
import { planBatch, type PendingRun } from "./order";

export { NOT_DOWNLOADED };

/** The surface of `LocalEngine` the runner drives. */
export interface ReplayEngine {
  readonly loadedModel: ModelId | null;
  /** The loaded model and backend as a variant key, or null. */
  readonly loadedVariant: LocalVariantKey | null;
  readonly backend: LocalBackend | null;
  readonly dtype: Record<string, string> | null;
  readonly threads: number | null;
  load(variant: LocalVariant, onProgress?: (loaded: number, total: number) => void): Promise<{ loadMs: number }>;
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
  /** Whether the variant's files are downloaded. Runs never download: a missing variant is skipped. */
  isCached: (variant: LocalVariantKey) => Promise<boolean>;
  rand?: () => number;
  /** Clock for progress throttling; defaults to `performance.now`. */
  now?: () => number;
  /** Defaults to the IndexedDB store. */
  store?: RunnerStore;
  /** Starts measuring the page's memory, lag and CPU pressure around a measured run. Off when absent. */
  probe?: () => ResourceProbe;
}

export interface RunState {
  clipId: string;
  variant: VariantKey;
  status: "queued" | "loading" | "running" | "done" | "error";
  interimText: string;
  entry?: LogEntry;
  progress?: number;
}

type EntryError = LogEntry["error"];
type LoadInfo = { loadMs: number; modelLoad: "cold" | "cached" };

interface VariantContext {
  batchId: string;
  order: number;
  variant: LocalVariantKey;
  model: LocalModelId;
  backend: LocalBackend;
  modelVersion: string;
  /** Clip id to its position within the batch (by recorded index). */
  clipIndexOf: Map<string, number>;
}

interface RunContext extends VariantContext {
  clipIndex: number;
  clip: Clip;
}

interface Collector {
  events: LogEntry["events"];
  state: RunState | null;
}

const WARMUP_SAMPLES = 16000;
const WARMUP_DURATION_MS = WARMUP_AUDIO.durationMs;
const PROGRESS_INTERVAL_MS = 100;
/** Error kinds after which the engine has reset its worker and the model must be reloaded. */
const RESET_KINDS: readonly string[] = ["timeout", "crash", "oom"];
/** One reload and warm-up retry per variant per batch when the warm-up resets the engine. */
const WARMUP_RETRIES = 1;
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

function runId(clipId: string, variant: VariantKey): string {
  return `${clipId}\u0000${variant}`;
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
 * Runs queued clips through local model variants (a model on one backend), variant by variant
 * (spec section 11). Runs never download models: a variant whose files are missing is skipped.
 * Each batch takes every pending run; runs enqueued during a batch wait for the next one.
 */
export class QueueRunner {
  private readonly opts: QueueRunnerOptions;
  private readonly store: RunnerStore;
  private readonly rand: () => number;
  private readonly now: () => number;
  private readonly pending = new Map<string, PendingRun>();
  /** Clips removed while the current batch runs. */
  private readonly cancelled = new Set<string>();
  private readonly runListeners = new Set<(s: RunState) => void>();
  private readonly startListeners = new Set<() => void>();
  private readonly idleListeners = new Set<() => void>();
  private running = false;
  /** Set after a timeout, crash or out-of-memory error: the next run reloads the model. */
  private needsReload = false;
  private current: Collector | null = null;
  /** Runs of the current batch that have not yet reached done or error, by run key. */
  private readonly unfinished = new Map<string, PendingRun>();

  constructor(opts: QueueRunnerOptions) {
    this.opts = opts;
    this.store = opts.store ?? db;
    this.rand = opts.rand ?? Math.random;
    this.now = opts.now ?? (() => performance.now());
    for (const type of ["interim", "final", "error"] as const) opts.engine.on(type, (e) => this.onEngineEvent(e));
  }

  get isRunning(): boolean {
    return this.running;
  }

  on(event: "run", cb: (s: RunState) => void): void;
  on(event: "start" | "idle", cb: () => void): void;
  on(event: "run" | "start" | "idle", cb: ((s: RunState) => void) | (() => void)): void {
    if (event === "run") this.runListeners.add(cb as (s: RunState) => void);
    else if (event === "start") this.startListeners.add(cb as () => void);
    else this.idleListeners.add(cb as () => void);
  }

  /** Queues `clip` for each local variant in `variants` (Web Speech is skipped). A run already pending is not added twice. */
  enqueue(clip: Clip, variants: readonly VariantKey[]): void {
    if (clip.wav === null) return;
    for (const variant of variants) {
      if (!isLocalVariantKey(variant)) continue;
      const key = runId(clip.id, variant);
      if (this.pending.has(key)) continue;
      this.pending.set(key, { clipId: clip.id, clipIndex: clip.index, variant });
      this.emitRun({ clipId: clip.id, variant, status: "queued", interimText: "" });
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
    this.notify(this.startListeners, "start");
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
      await this.abandonBatch();
    } finally {
      this.running = false;
      this.cancelled.clear();
      this.unfinished.clear();
      this.notify(this.idleListeners, "idle");
    }
  }

  private notify(listeners: Set<() => void>, name: string): void {
    for (const cb of listeners) {
      try {
        cb();
      } catch (err) {
        console.error(`Queue ${name} listener failed`, err);
      }
    }
  }

  /** After an unexpected error: clears the marker and marks the batch's unfinished runs as failed. */
  private async abandonBatch(): Promise<void> {
    try {
      await this.store.setInProgress(null);
    } catch (err) {
      console.error("Clearing the in-progress marker failed", err);
    }
    const runs = [...this.unfinished.values()];
    this.unfinished.clear();
    for (const run of runs) {
      if (this.cancelled.has(run.clipId)) continue;
      this.emitRun({ clipId: run.clipId, variant: run.variant, status: "error", interimText: "" });
    }
  }

  private async runBatch(batch: PendingRun[]): Promise<void> {
    this.unfinished.clear();
    for (const run of batch) this.unfinished.set(runId(run.clipId, run.variant), run);
    const batchId = crypto.randomUUID();
    const plan = planBatch(batch, this.opts.engine.loadedVariant, this.rand);
    const recorded = new Map<string, number>();
    for (const run of batch) recorded.set(run.clipId, run.clipIndex);
    const clipIndexOf = new Map(
      [...recorded.entries()].sort((a, b) => a[1] - b[1]).map(([clipId], i) => [clipId, i] as const),
    );
    for (const [order, { variant, clipIds }] of plan.entries()) {
      const { model, backend } = localVariantOf(variant);
      const cat = getEntry(model);
      const modelVersion = `${cat.repo ?? ""}@${cat.revision ?? ""}`;
      await this.runVariant({ batchId, order, variant, model, backend, modelVersion, clipIndexOf }, clipIds);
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

  /** The same model loaded on the other backend is a different variant and must be loaded. */
  private mustLoad(variant: LocalVariantKey): boolean {
    return this.opts.engine.loadedVariant !== variant || this.needsReload;
  }

  private async runVariant(mc: VariantContext, clipIds: string[]): Promise<void> {
    const { variant } = mc;
    // Downloads happen only in the Models panel; a variant deleted since its clips were recorded is skipped.
    if (this.mustLoad(variant) && !(await this.opts.isCached(variant))) {
      await this.failRemaining(mc, clipIds, 0, { kind: "other", message: NOT_DOWNLOADED });
      return;
    }

    let warmupRetries = WARMUP_RETRIES;
    for (const [i, clipId] of clipIds.entries()) {
      if (this.cancelled.has(clipId)) continue;
      const clip = await this.store.getClip(clipId);
      if (!clip) continue;
      const ctx: RunContext = { ...mc, clipIndex: mc.clipIndexOf.get(clipId) ?? 0, clip };
      const startedAt = new Date().toISOString();

      let load: LoadInfo | null = null;
      if (this.mustLoad(variant)) {
        for (;;) {
          // Written before load and warm-up so a tab crash there is still recovered, naming the phase.
          await this.setMarker(ctx, "load", startedAt);
          try {
            load = await this.loadVariant(mc, clipIds.slice(i));
          } catch (err) {
            await this.failRemaining(mc, clipIds, i, toEntryError(err));
            return;
          }
          await this.setMarker(ctx, "warmup", startedAt);
          const warmupError = await this.warmUp(ctx);
          if (warmupError === null || !RESET_KINDS.includes(warmupError.kind)) break;
          if (warmupRetries <= 0) {
            await this.failRemaining(mc, clipIds, i, warmupError);
            return;
          }
          warmupRetries--;
        }
      }
      await this.setMarker(ctx, "run", startedAt, load);
      await this.measuredRun(ctx, load);
    }
  }

  private async setMarker(ctx: RunContext, phase: RunPhase, startedAt: string, load: LoadInfo | null = null): Promise<void> {
    const { engine } = this.opts;
    const loaded = phase !== "load";
    await this.store.setInProgress({
      sessionId: this.opts.sessionId,
      clipId: ctx.clip.id,
      variant: ctx.variant,
      model: ctx.model,
      batchId: ctx.batchId,
      order: ctx.order,
      clipIndex: ctx.clipIndex,
      backend: ctx.backend,
      startedAt,
      revision: ctx.modelVersion,
      phase,
      dtype: loaded ? engine.dtype : null,
      threads: loaded ? engine.threads : null,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      modelLoad: load?.modelLoad ?? "none",
      modelLoadMs: load?.loadMs ?? null,
    });
  }

  private async loadVariant(mc: VariantContext, clipIds: string[]): Promise<LoadInfo> {
    const { engine } = this.opts;
    const { variant, model, backend } = mc;
    let last = this.now();
    const emitProgress = (progress: number) => {
      for (const clipId of clipIds) {
        if (!this.cancelled.has(clipId)) this.emitRun({ clipId, variant, status: "loading", interimText: "", progress });
      }
    };
    const cached = await this.opts.isCached(variant);
    emitProgress(0);
    // `load` of the already loaded id is a no-op, so a forced reload disposes first.
    // Loading a different variant disposes the current one inside the engine.
    if (this.needsReload && engine.loadedModel !== null) {
      try {
        await engine.unload();
      } catch (err) {
        console.warn("Unload before reload failed", err);
      }
    }
    this.needsReload = false;
    const { loadMs } = await engine.load({ model, backend }, (loaded, total) => {
      const progress = total > 0 ? Math.min(1, loaded / total) : 0;
      const t = this.now();
      if (progress < 1 && t - last < PROGRESS_INTERVAL_MS) return;
      last = t;
      emitProgress(progress);
    });
    return { loadMs, modelLoad: cached ? "cached" : "cold" };
  }

  /**
   * One discarded transcription of 1 s of silence after each load, logged with `run.warmup: true`.
   * Returns the warm-up's error, if any.
   */
  private async warmUp(ctx: RunContext): Promise<EntryError> {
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
    return error;
  }

  /** The in-progress marker must already be set; it is cleared here. */
  private async measuredRun(ctx: RunContext, load: LoadInfo | null): Promise<void> {
    const { engine } = this.opts;
    const { clip, variant } = ctx;
    const settings = this.opts.settings();
    const durationMs = clip.stats.durationMs;
    const timeoutMs = Math.max(settings.timeoutMinMs, settings.timeoutMultiplier * durationMs);
    const timestamp = new Date().toISOString();
    const state: RunState = { clipId: clip.id, variant, status: "running", interimText: "" };
    this.emitRun(state);
    const recordingAtStart = this.opts.isRecording();
    const collector: Collector = { events: [], state };
    this.current = collector;
    let result: TranscribeResult | null = null;
    let error: EntryError = null;
    let probe: ResourceProbe | null = null;
    try {
      if (clip.wav === null) throw new Error("This clip has no audio.");
      const { pcm } = decodeWav(await clip.wav.arrayBuffer());
      probe = this.opts.probe?.() ?? null;
      result = await engine.transcribe(pcm, { durationMs, timeoutMs });
    } catch (err) {
      error = this.handleRunError(err);
    } finally {
      this.current = null;
    }
    // Measuring must never fail the run it describes.
    const resources = await probe?.stop().catch(() => undefined);
    const entry = this.entry(ctx, {
      warmup: false,
      ...(resources ? { resources } : {}),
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

  /**
   * Logs `error` for every remaining clip of the variant from position `from` in `clipIds` on
   * (not downloaded, load failed or warm-up failed twice), then clears the in-progress marker.
   */
  private async failRemaining(
    mc: VariantContext,
    clipIds: string[],
    from: number,
    error: NonNullable<EntryError>,
  ): Promise<void> {
    for (const clipId of clipIds.slice(from)) {
      if (this.cancelled.has(clipId)) continue;
      const clip = await this.store.getClip(clipId);
      if (!clip) continue;
      const entry = this.entry(
        { ...mc, clipIndex: mc.clipIndexOf.get(clipId) ?? 0, clip },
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
      this.emitRun({ clipId, variant: mc.variant, status: "error", interimText: "", entry });
    }
    await this.store.setInProgress(null);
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
      resources?: ResourceUsage;
    },
  ): LogEntry {
    const { engine } = this.opts;
    const { result } = r;
    return buildEntry({
      sessionId: this.opts.sessionId,
      clip: ctx.clip,
      model: ctx.model,
      engine: "local",
      // The variant's backend, also for runs that never loaded, so every entry groups with its variant.
      backend: ctx.backend,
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
      ...(r.resources ? { resources: r.resources } : {}),
      ...(r.warmup ? { audio: WARMUP_AUDIO, referenceText: "" } : {}),
    });
  }

  private onEngineEvent(e: SttEvent): void {
    try {
      const c = this.current;
      if (!c || e.type === "status") return;
      c.events.push(e.text === undefined ? { type: e.type, tMs: e.tMs } : { type: e.type, tMs: e.tMs, text: e.text });
      if (e.type === "interim" && c.state) {
        c.state.interimText = e.text ?? "";
        this.emitRun(c.state);
      }
    } catch (err) {
      console.error("Queue engine event routing failed", err);
    }
  }

  /** Listener errors are logged and never stop the queue. */
  private emitRun(s: RunState): void {
    if (s.status === "done" || s.status === "error") this.unfinished.delete(runId(s.clipId, s.variant));
    for (const cb of this.runListeners) {
      try {
        cb({ ...s });
      } catch (err) {
        console.error("Queue run listener failed", err);
      }
    }
  }
}
