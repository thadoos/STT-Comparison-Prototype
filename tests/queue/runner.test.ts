import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { encodeWav } from "../../src/audio/wav";
import { EngineError, type LocalEngine } from "../../src/engines/local/local-engine";
import type { SttEvent } from "../../src/engines/types";
import type { DeviceInfo, LogEntry } from "../../src/log/schema";
import type { ResourceProbe, ResourceUsage } from "../../src/metrics/resource-probe";
import { QueueRunner, type ReplayEngine, type RunnerStore, type RunState } from "../../src/queue/runner";
import * as db from "../../src/store/db";
import { clearAll, deleteClip, getInProgress, listEntries, putClip, type InProgress } from "../../src/store/db";
import { NOT_DOWNLOADED } from "../../src/log/schema";
import { variantKey, type LocalVariant } from "../../src/models/variant";
import { DEFAULT_SETTINGS, DEFAULT_TAGS, type Clip, type ModelId, type Settings, type LocalVariantKey } from "../../src/types";

const device: DeviceInfo = {
  userAgent: "ua", platform: "p", memoryGb: null, cores: null, webgpu: false, gpuAdapter: null, storagePersisted: false,
};

// Compile-time check: the real engine satisfies the runner's engine surface.
const _whisperIsReplay: (e: LocalEngine) => ReplayEngine = (e) => e;
void _whisperIsReplay;

const TINY: ModelId = "whisper-tiny.en";
const BASE: ModelId = "whisper-base.en";
const TV: LocalVariantKey = "whisper-tiny.en@wasm";
const BV: LocalVariantKey = "whisper-base.en@wasm";

function makeClip(id: string, index: number): Clip {
  return {
    id, sessionId: "s1", index, createdAt: "2026-12-05T00:00:00Z",
    wav: encodeWav(new Float32Array(32000).fill(0.1), 16000),
    stats: { durationMs: 2000, peak: 0.1, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: null, noiseSuppression: null, autoGainControl: null, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText: "hello", tags: { ...DEFAULT_TAGS }, models: [TV, BV],
  };
}

type Hook = (call: { n: number; model: ModelId | null; audio: Float32Array; timeoutMs: number }) => void | Promise<void>;

class FakeEngine implements ReplayEngine {
  loadedModel: ModelId | null = null;
  get loadedVariant(): LocalVariantKey | null {
    return this.loadedModel && this.loadedModel !== "web-speech" && this.backend ? variantKey(this.loadedModel, this.backend) : null;
  }
  backend: "webgpu" | "wasm" | null = null;
  dtype: Record<string, string> | null = null;
  threads: number | null = null;
  calls: string[] = [];
  loads: ModelId[] = [];
  transcribeCount = 0;
  onTranscribe: Hook | null = null;
  onLoad: ((id: ModelId) => void | Promise<void>) | null = null;
  progressSteps: number[] = [50, 100];
  /** Like the real engine: timeout, crash and oom reset the worker and clear the loaded model. */
  resetOnError = false;
  private listeners = new Map<string, ((e: SttEvent) => void)[]>();

  /** Backends of each load, in order. */
  loadBackends: string[] = [];

  async load(variant: LocalVariant, onProgress?: (loaded: number, total: number) => void): Promise<{ loadMs: number }> {
    const id = variant.model;
    this.loadBackends.push(variant.backend);
    this.calls.push(`load:${id}`);
    this.loads.push(id);
    if (this.onLoad) await this.onLoad(id);
    for (const step of this.progressSteps) onProgress?.(step, 100);
    this.loadedModel = id;
    this.backend = variant.backend;
    this.dtype = { encoder_model: "q8", decoder_model_merged: "q8" };
    this.threads = 4;
    return { loadMs: 123 };
  }

  async transcribe(audio: Float32Array, opts: { durationMs: number; timeoutMs: number }) {
    const n = this.transcribeCount++;
    this.calls.push(`transcribe:${this.loadedModel}:${audio.length}`);
    if (this.loadedModel === null) throw new EngineError("other", "No model loaded");
    try {
      if (this.onTranscribe) await this.onTranscribe({ n, model: this.loadedModel, audio, timeoutMs: opts.timeoutMs });
    } catch (err) {
      if (this.resetOnError && err instanceof EngineError && ["timeout", "crash", "oom"].includes(err.kind)) {
        this.loadedModel = null;
        this.backend = null;
        this.dtype = null;
        this.threads = null;
      }
      throw err;
    }
    this.emit({ type: "interim", text: "hel", tMs: 1 });
    this.emit({ type: "interim", text: "hello", tMs: 2 });
    this.emit({ type: "final", text: "hello", tMs: 10 });
    return { text: "hello", generateMs: 5, processingMs: 10, firstTextMs: 1 };
  }

  async unload(): Promise<void> {
    this.calls.push("unload");
    this.loadedModel = null;
    this.backend = null;
  }

  on(event: "interim" | "final" | "error", cb: (e: SttEvent) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), cb]);
  }

  private emit(e: SttEvent): void {
    for (const cb of this.listeners.get(e.type) ?? []) cb(e);
  }
}

interface Harness {
  engine: FakeEngine;
  runner: QueueRunner;
  states: RunState[];
  recording: { value: boolean };
  settings: Settings;
}

function makeRunner(opts: {
  /** Whether a variant is downloaded; every variant is by default. */
  cached?: (variant: LocalVariantKey) => boolean;
  settings?: Partial<Settings>;
  now?: () => number;
  store?: RunnerStore;
  probe?: () => ResourceProbe;
} = {}): Harness {
  const engine = new FakeEngine();
  const recording = { value: false };
  const settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const runner = new QueueRunner({
    engine,
    sessionId: "s1",
    device: () => device,
    settings: () => settings,
    isRecording: () => recording.value,
    isCached: async (v) => (opts.cached ? opts.cached(v) : true),
    rand: () => 0.5,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.store ? { store: opts.store } : {}),
    ...(opts.probe ? { probe: opts.probe } : {}),
  });
  const states: RunState[] = [];
  runner.on("run", (s) => states.push({ ...s }));
  return { engine, runner, states, recording, settings };
}

function runToIdle(runner: QueueRunner): Promise<void> {
  return new Promise((resolve) => {
    runner.on("idle", () => resolve());
    runner.start();
  });
}

async function entries(): Promise<LogEntry[]> {
  return (await listEntries()).map((e) => e.entry);
}

const measured = (es: LogEntry[]) => es.filter((e) => !e.run.warmup);
const warmups = (es: LogEntry[]) => es.filter((e) => e.run.warmup);

let c1: Clip;
let c2: Clip;
let c3: Clip;

beforeEach(async () => {
  await clearAll();
  c1 = makeClip("c1", 1);
  c2 = makeClip("c2", 2);
  c3 = makeClip("c3", 3);
  for (const c of [c1, c2, c3]) await putClip(c);
});

describe("QueueRunner", () => {
  it("ignores a clip with no audio", () => {
    const h = makeRunner();
    h.runner.enqueue({ ...makeClip("imported", 1), wav: null }, [TV, BV]);
    expect(h.states).toEqual([]);
  });

  it("processes two clips x two models with exactly two loads", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    await runToIdle(h.runner);
    expect(h.engine.loads).toHaveLength(2);
    expect(new Set(h.engine.loads)).toEqual(new Set([TINY, BASE]));
    const es = measured(await entries());
    expect(es).toHaveLength(4);
    const batchIds = new Set(es.map((e) => e.run.batchId));
    expect(batchIds.size).toBe(1);
    expect([...batchIds][0]).toMatch(/[0-9a-f-]{36}/);
    for (const e of es) {
      expect(e.error).toBeNull();
      expect(e.finalText).toBe("hello");
      expect(e.mode).toBe("replay");
      expect(e.engine).toBe("local");
      expect(e.family).toBe("whisper");
      expect(e.backend).toBe("wasm");
      expect(e.backendDetail.threads).toBe(4);
      expect(e.backendDetail.backendPreference).toBeUndefined();
      expect(e.timings.processingMs).toBe(10);
      expect(e.timings.generateMs).toBe(5);
      expect(e.timings.firstTextMs).toBe(1);
      expect(e.versions.model).toMatch(/^onnx-community\/whisper-(tiny|base)\.en@[0-9a-f]{40}$/);
      expect(e.events.map((ev) => ev.type)).toEqual(["interim", "interim", "final"]);
      expect(e.output.interimCount).toBe(2);
    }
    // Model order: position within the batch; clip index: position of the clip within the batch.
    const firstModel = h.engine.loads[0];
    expect(es.filter((e) => e.model === firstModel).map((e) => [e.clipId, e.run.order, e.run.clipIndex])).toEqual([
      ["c1", 0, 0],
      ["c2", 0, 1],
    ]);
    expect(es.filter((e) => e.model !== firstModel).every((e) => e.run.order === 1)).toBe(true);
    // Each model is loaded once and runs all its clips before the next model loads.
    const loadIdx = h.engine.calls.findIndex((c, i) => i > 0 && c.startsWith("load:"));
    expect(h.engine.calls.slice(0, loadIdx).filter((c) => c.startsWith("transcribe:"))).toHaveLength(3);
    const done = h.states.filter((s) => s.status === "done");
    expect(done).toHaveLength(4);
    expect(done.every((s) => s.entry !== undefined)).toBe(true);
  });

  describe("resource measurements", () => {
    const usage: ResourceUsage = {
      heapStartMb: 10, heapPeakMb: 30, heapEndMb: 20, uaMemoryStartMb: null, uaMemoryEndMb: null,
      longTaskCount: 2, longTaskTotalMs: 140, longTaskMaxMs: 90, maxDriftMs: 120, slowFrames: 3,
      worstFrameMs: 110, cpuPressurePeak: "fair", hiddenMs: 0,
    };

    it("logs the probe's result on each measured run, not on warm-ups, and measures once per run", async () => {
      let started = 0;
      const h = makeRunner({ probe: () => (started++, { stop: async () => usage }) });
      h.runner.enqueue(c1, [TV]);
      h.runner.enqueue(c2, [TV]);
      await runToIdle(h.runner);
      const es = await entries();
      expect(measured(es).map((e) => e.resources)).toEqual([usage, usage]);
      expect(warmups(es).every((e) => e.resources === undefined)).toBe(true);
      expect(started).toBe(2);
    });

    it("still logs the run when the probe fails", async () => {
      const h = makeRunner({ probe: () => ({ stop: async () => Promise.reject(new Error("probe broke")) }) });
      h.runner.enqueue(c1, [TV]);
      await runToIdle(h.runner);
      const [e] = measured(await entries());
      expect(e?.error).toBeNull();
      expect(e?.finalText).toBe("hello");
      expect(e?.resources).toBeUndefined();
    });

    it("leaves entries without resources when no probe is configured", async () => {
      const h = makeRunner();
      h.runner.enqueue(c1, [TV]);
      await runToIdle(h.runner);
      expect(measured(await entries())[0]?.resources).toBeUndefined();
    });
  });

  it("first measured run after each load is preceded by a warm-up entry", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    await runToIdle(h.runner);
    const es = await entries();
    expect(warmups(es)).toHaveLength(2);
    for (const model of [TINY, BASE]) {
      const forModel = es.filter((e) => e.model === model);
      expect(forModel[0]?.run.warmup).toBe(true);
      expect(forModel[0]?.clipId).toBe("c1");
      expect(forModel[1]?.run.warmup).toBe(false);
      expect(forModel[1]?.timings.modelLoad).toBe("cached");
      expect(forModel[1]?.timings.modelLoadMs).toBe(123);
      expect(forModel[2]?.timings.modelLoad).toBe("none");
      expect(forModel[2]?.timings.modelLoadMs).toBeNull();
    }
    // Warm-up runs on 1 s of silence, right after each load.
    h.engine.calls.forEach((c, i) => {
      if (c.startsWith("load:")) expect(h.engine.calls[i + 1]).toBe(`transcribe:${c.slice(5)}:16000`);
    });
  });

  it("warm-up entries log the silence's audio and no reference", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    const [w] = warmups(await entries());
    expect(w?.audio).toEqual({ durationMs: 1000, peak: 0, clipped: false, tooQuiet: true, file: "" });
    expect(w?.referenceText).toBe("");
    expect(w?.accuracy.wer).toBeNull();
    expect(w?.accuracy.exactMatch).toBeNull();
    expect(w?.timings.rtf).toBe(10 / 1000);
  });

  it("logs modelLoad cached when the model was cached before loading", async () => {
    const h = makeRunner({ cached: () => true });
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    const [e] = measured(await entries());
    expect(e?.timings.modelLoad).toBe("cached");
  });

  it("already-loaded model logs modelLoad \"none\"", async () => {
    const h = makeRunner({ cached: () => true });
    await h.engine.load({ model: TINY, backend: "wasm" });
    h.engine.loads = [];
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([]);
    const es = await entries();
    expect(warmups(es)).toHaveLength(0);
    expect(es).toHaveLength(1);
    expect(es[0]?.timings.modelLoad).toBe("none");
    expect(es[0]?.timings.modelLoadMs).toBeNull();
  });

  it("a variant that is not downloaded is skipped with a Not downloaded error and never downloaded", async () => {
    const h = makeRunner({ cached: (v) => v === TV });
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([TINY]);
    const es = measured(await entries());
    const base = es.filter((e) => e.model === BASE);
    expect(base.map((e) => e.clipId)).toEqual(["c1", "c2"]);
    for (const e of base) {
      expect(e.error).toEqual({ kind: "other", message: NOT_DOWNLOADED });
      expect(e.finalText).toBe("");
      expect(e.backend).toBe("wasm");
      expect(e.backendDetail.dtype).toBeNull();
    }
    expect(es.filter((e) => e.model === TINY && e.error === null)).toHaveLength(2);
    expect(h.states.filter((s) => s.variant === BV && s.status === "error")).toHaveLength(2);
  });

  it("runs the same model on both backends as two variants with their own loads", async () => {
    const TG: LocalVariantKey = "whisper-tiny.en@webgpu";
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, TG]);
    h.runner.enqueue(c2, [TG]);
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([TINY, TINY]);
    expect([...h.engine.loadBackends].sort()).toEqual(["wasm", "webgpu"]);
    const es = measured(await entries());
    expect(es.filter((e) => e.backend === "webgpu").map((e) => e.clipId)).toEqual(["c1", "c2"]);
    expect(es.filter((e) => e.backend === "wasm").map((e) => e.clipId)).toEqual(["c1"]);
    expect(new Set(es.map((e) => e.run.order))).toEqual(new Set([0, 1]));
  });

  it("a model loaded on the other backend is reloaded for this variant", async () => {
    const h = makeRunner();
    await h.engine.load({ model: TINY, backend: "webgpu" });
    h.engine.loads = [];
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([TINY]);
    expect(h.engine.loadedVariant).toBe(TV);
    const [e] = measured(await entries());
    expect(e?.timings.modelLoad).toBe("cached");
  });

  it("clip enqueued mid-batch waits for next batch", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, BV]);
    h.engine.onTranscribe = ({ n }) => {
      if (n === 1) h.runner.enqueue(c3, [TV, BV]); // during the first measured run
    };
    await runToIdle(h.runner);
    const es = measured(await entries());
    expect(es).toHaveLength(4);
    const b1 = es.filter((e) => e.clipId === "c1").map((e) => e.run.batchId);
    const b2 = es.filter((e) => e.clipId === "c3").map((e) => e.run.batchId);
    expect(new Set(b1).size).toBe(1);
    expect(new Set(b2).size).toBe(1);
    expect(b1[0]).not.toBe(b2[0]);
    // All c1 runs finished before any c3 run.
    expect(es.map((e) => e.clipId)).toEqual(["c1", "c1", "c3", "c3"]);
    // The loaded model goes first in the next batch and is not reloaded.
    expect(h.engine.loads).toHaveLength(3);
    const c3first = es[2];
    expect(c3first?.timings.modelLoad).toBe("none");
    expect(h.states.some((s) => s.clipId === "c3" && s.status === "queued")).toBe(true);
  });

  it("concurrentRecording true when isRecording returns true", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    // Recording starts during the c1 run (true only at its end) and is still on for c2 (true at start).
    h.engine.onTranscribe = ({ n }) => {
      if (n === 1) h.recording.value = true;
    };
    await runToIdle(h.runner);
    const es = measured(await entries());
    expect(es.map((e) => [e.clipId, e.run.concurrentRecording])).toEqual([
      ["c1", true],
      ["c2", true],
    ]);
  });

  it("concurrentRecording false when not recording", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    const es = await entries();
    expect(es.every((e) => e.run.concurrentRecording === false)).toBe(true);
  });

  it("timeout error is logged and next run reloads", async () => {
    // Cached once downloaded by the first load.
    const h: Harness = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    h.runner.enqueue(c3, [TV]);
    const timeouts: number[] = [];
    h.engine.onTranscribe = ({ n, timeoutMs }) => {
      timeouts.push(timeoutMs);
      // n=0 warm-up, n=1 c1, n=2 c2. The fake keeps loadedModel set, so the runner must force the reload.
      if (n === 2) throw new EngineError("timeout", "No result after 60000 ms");
    };
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([TINY, TINY]);
    const es = await entries();
    const m = measured(es);
    expect(m.map((e) => [e.clipId, e.error?.kind ?? null])).toEqual([
      ["c1", null],
      ["c2", "timeout"],
      ["c3", null],
    ]);
    expect(m[1]?.error?.message).toBe("No result after 60000 ms");
    expect(m[1]?.finalText).toBe("");
    expect(m[1]?.timings.processingMs).toBeNull();
    expect(m[1]?.timings.rtf).toBeNull();
    expect(m[2]?.timings.modelLoad).toBe("cached");
    expect(m[2]?.timings.modelLoadMs).toBe(123);
    expect(warmups(es).map((e) => e.clipId)).toEqual(["c1", "c3"]);
    // max(60000, 30 * 2000) for measured runs.
    expect(timeouts[1]).toBe(60000);
    expect(h.states.some((s) => s.clipId === "c2" && s.status === "error")).toBe(true);
  });

  it("non-EngineError exceptions are logged as kind other", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.engine.onTranscribe = ({ n }) => {
      if (n === 1) throw new Error("boom");
    };
    await runToIdle(h.runner);
    const [e] = measured(await entries());
    expect(e?.error).toEqual({ kind: "other", message: "boom" });
  });

  it("uses the timeout multiplier for long clips", async () => {
    const h = makeRunner({ settings: { timeoutMinMs: 1000, timeoutMultiplier: 3 } });
    h.runner.enqueue(c1, [TV]);
    const timeouts: number[] = [];
    h.engine.onTranscribe = ({ timeoutMs }) => void timeouts.push(timeoutMs);
    await runToIdle(h.runner);
    expect(timeouts).toEqual([3000, 6000]);
  });

  it("removed clip is skipped", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    h.runner.enqueue(c3, [TV]);
    h.runner.remove("c2");
    await deleteClip("c3");
    await runToIdle(h.runner);
    const es = await entries();
    expect(es.map((e) => e.clipId)).toEqual(["c1", "c1"]);
  });

  it("in-progress marker is cleared after each run", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    const markers: (string | null)[] = [];
    h.engine.onTranscribe = async ({ n }) => {
      const m = await getInProgress();
      markers.push(m?.clipId ?? null);
      if (n === 1) {
        expect(m?.model).toBe(TINY);
        expect(m?.backend).toBe("wasm");
        expect(m?.revision).toMatch(/^onnx-community\/whisper-tiny\.en@[0-9a-f]{40}$/);
      }
      if (n === 2) throw new EngineError("crash", "worker died");
    };
    await runToIdle(h.runner);
    // The marker covers load and warm-up of the clip about to run; none is left after.
    expect(markers).toEqual(["c1", "c1", "c2"]);
    expect(await getInProgress()).toBeNull();
  });

  it("emits loading progress, interim text and done states", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    const statuses = h.states.map((s) => s.status);
    expect(statuses[0]).toBe("queued");
    expect(h.states.filter((s) => s.status === "loading").map((s) => s.progress)).toEqual([0, 1]);
    expect(statuses).toContain("running");
    expect(h.states.filter((s) => s.status === "running").map((s) => s.interimText)).toContain("hello");
    expect(statuses.at(-1)).toBe("done");
  });

  it("ignores duplicate enqueues and web-speech, and start is idempotent", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, "web-speech"]);
    h.runner.enqueue(c1, [TV]);
    let idles = 0;
    let starts = 0;
    h.runner.on("idle", () => idles++);
    h.runner.on("start", () => starts++);
    h.runner.start();
    h.runner.start();
    expect(starts).toBe(1);
    expect(h.runner.isRunning).toBe(true);
    await runToIdle(h.runner);
    expect(h.runner.isRunning).toBe(false);
    expect(idles).toBe(1);
    expect(h.engine.loads).toEqual([TINY]);
    expect(measured(await entries())).toHaveLength(1);
  });

  it("unloads after the batch when the setting is on", async () => {
    const h = makeRunner({ settings: { unloadAfterBatch: true } });
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    expect(h.engine.calls.at(-1)).toBe("unload");
    expect(h.engine.loadedModel).toBeNull();
  });

  it("uses the stored reference text at run time", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    await putClip({ ...c1, referenceText: "goodbye" });
    await runToIdle(h.runner);
    const [e] = measured(await entries());
    expect(e?.referenceText).toBe("goodbye");
  });

  it("clipIndex is the clip's position within the batch across model selections", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [BV]);
    h.runner.enqueue(c3, [TV, BV]);
    await runToIdle(h.runner);
    const es = await entries();
    const idx = (model: ModelId) => es.filter((e) => e.model === model).map((e) => [e.clipId, e.run.warmup, e.run.clipIndex]);
    expect(idx(TINY)).toEqual([["c1", true, 0], ["c1", false, 0], ["c3", false, 2]]);
    expect(idx(BASE)).toEqual([["c2", true, 1], ["c2", false, 1], ["c3", false, 2]]);
  });

  it("marker during load and warm-up records the clip about to run", async () => {
    const h = makeRunner();
    h.runner.enqueue(c2, [TV]);
    const seen: (string | null)[] = [];
    h.engine.onLoad = async () => void seen.push((await getInProgress())?.clipId ?? null);
    await runToIdle(h.runner);
    expect(seen).toEqual(["c2"]);
    const m = await getInProgress();
    expect(m).toBeNull();
  });

  it("remove() during a running batch skips that clip's remaining runs", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    h.runner.enqueue(c3, [TV, BV]);
    h.engine.onTranscribe = ({ n }) => {
      if (n === 1) h.runner.remove("c2"); // during the first measured run (c1)
    };
    await runToIdle(h.runner);
    const es = measured(await entries());
    expect(es.map((e) => `${e.model}:${e.clipId}`)).toEqual([
      `${TINY}:c1`, `${TINY}:c3`, `${BASE}:c1`, `${BASE}:c3`,
    ]);
    // Loading the next model does not announce the removed clip.
    expect(h.states.some((s) => s.clipId === "c2" && s.variant === BV && s.status === "loading")).toBe(false);
  });

  it("load failure logs errors for that model's clips and continues to the next model", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    h.engine.onLoad = (id) => {
      if (id === TINY) throw new EngineError("oom", "Out of memory while loading");
    };
    await runToIdle(h.runner);
    const es = await entries();
    const tiny = es.filter((e) => e.model === TINY);
    expect(tiny.map((e) => [e.clipId, e.run.warmup, e.error?.kind, e.run.clipIndex])).toEqual([
      ["c1", false, "oom", 0],
      ["c2", false, "oom", 1],
    ]);
    expect(tiny.every((e) => e.backend === "wasm" && e.backendDetail.dtype === null && e.timings.modelLoadMs === null)).toBe(true);
    expect(measured(es).filter((e) => e.model === BASE && e.error === null)).toHaveLength(2);
    expect(await getInProgress()).toBeNull();
  });

  it("a variant that is not downloaded leaves no marker", async () => {
    const h = makeRunner({ cached: () => false });
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    expect(await getInProgress()).toBeNull();
  });

  it("warm-up failure that resets the engine retries one reload and warm-up", async () => {
    const h = makeRunner();
    h.engine.resetOnError = true;
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    h.engine.onTranscribe = ({ n }) => {
      if (n === 0) throw new EngineError("timeout", "No result after 60000 ms"); // first warm-up
    };
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([TINY, TINY]);
    const es = await entries();
    expect(es.map((e) => [e.clipId, e.run.warmup, e.error?.kind ?? null])).toEqual([
      ["c1", true, "timeout"],
      ["c1", true, null],
      ["c1", false, null],
      ["c2", false, null],
    ]);
    expect(es[2]?.timings.modelLoadMs).toBe(123);
    expect(es[2]?.timings.modelLoad).toBe("cached");
  });

  it("repeated warm-up failure fails that model's clips without load attribution and continues", async () => {
    const h = makeRunner();
    h.engine.resetOnError = true;
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    h.engine.onTranscribe = ({ model }) => {
      if (model === TINY) throw new EngineError("crash", "Worker crashed");
    };
    await runToIdle(h.runner);
    expect(h.engine.loads).toEqual([TINY, TINY, BASE]);
    const es = await entries();
    const tiny = es.filter((e) => e.model === TINY);
    expect(tiny.map((e) => [e.clipId, e.run.warmup, e.error?.kind])).toEqual([
      ["c1", true, "crash"],
      ["c1", true, "crash"],
      ["c1", false, "crash"],
      ["c2", false, "crash"],
    ]);
    for (const e of measured(tiny)) {
      expect(e.error?.message).toBe("Worker crashed");
      expect(e.timings.modelLoadMs).toBeNull();
      expect(e.timings.modelLoad).toBe("none");
    }
    expect(measured(es).filter((e) => e.model === BASE && e.error === null)).toHaveLength(2);
    expect(await getInProgress()).toBeNull();
  });

  it("throttles loading progress to one emit per 100 ms per model", async () => {
    let t = 0;
    const h = makeRunner({ now: () => t });
    h.engine.progressSteps = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    h.engine.onLoad = () => void 0;
    const origLoad = h.engine.load.bind(h.engine);
    h.engine.load = async (id, onProgress) =>
      origLoad(id, (loaded, total) => {
        t += 40;
        onProgress?.(loaded, total);
      });
    h.runner.enqueue(c1, [TV]);
    await runToIdle(h.runner);
    // t = 40, 80, ... 400: emits at 0 (start), 120, 240, 360, and the final 100%.
    expect(h.states.filter((s) => s.status === "loading").map((s) => s.progress)).toEqual([0, 0.3, 0.6, 0.9, 1]);
  });

  it("a throwing listener does not stop the queue", async () => {
    const h = makeRunner();
    h.runner.on("run", () => {
      throw new Error("ui bug");
    });
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    await runToIdle(h.runner);
    expect(measured(await entries())).toHaveLength(2);
    expect(await getInProgress()).toBeNull();
  });

  it("marker phase moves from load to warmup to run, with load attribution on the run", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    h.runner.enqueue(c2, [TV]);
    const seen: (Partial<InProgress> | null)[] = [];
    const snap = async () => {
      const m = await getInProgress();
      seen.push(m && { clipId: m.clipId, phase: m.phase, dtype: m.dtype, threads: m.threads, modelLoad: m.modelLoad, modelLoadMs: m.modelLoadMs });
    };
    h.engine.onLoad = snap;
    h.engine.onTranscribe = snap;
    await runToIdle(h.runner);
    const dtype = { encoder_model: "q8", decoder_model_merged: "q8" };
    expect(seen).toEqual([
      { clipId: "c1", phase: "load", dtype: null, threads: null, modelLoad: "none", modelLoadMs: null },
      { clipId: "c1", phase: "warmup", dtype, threads: 4, modelLoad: "none", modelLoadMs: null },
      { clipId: "c1", phase: "run", dtype, threads: 4, modelLoad: "cached", modelLoadMs: 123 },
      { clipId: "c2", phase: "run", dtype, threads: 4, modelLoad: "none", modelLoadMs: null },
    ]);
    const m = await getInProgress();
    expect(m).toBeNull();
  });

  it("an error escaping the batch clears the marker and fails the batch's unfinished runs", async () => {
    let adds = 0;
    const store: RunnerStore = {
      getClip: db.getClip,
      setInProgress: db.setInProgress,
      addEntry: async (e) => {
        // The warm-up entry is stored; the first measured entry fails.
        if (++adds === 2) throw new Error("quota exceeded");
        return db.addEntry(e);
      },
    };
    const h = makeRunner({ store });
    h.runner.enqueue(c1, [TV, BV]);
    h.runner.enqueue(c2, [TV, BV]);
    await runToIdle(h.runner);
    expect(await getInProgress()).toBeNull();
    const final = new Map(h.states.map((s) => [`${s.clipId}:${s.variant}`, s.status]));
    expect([...final.values()].every((st) => st === "error")).toBe(true);
    expect(final.size).toBe(4);
    expect(h.runner.isRunning).toBe(false);
  });

  it("entries no longer carry a backend preference; the marker names the variant", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, [TV]);
    const seen: (Partial<InProgress> | null)[] = [];
    h.engine.onLoad = async () => {
      const m = await getInProgress();
      seen.push(m && { variant: m.variant, model: m.model, backend: m.backend, backendPreference: m.backendPreference });
    };
    await runToIdle(h.runner);
    expect(seen).toEqual([{ variant: TV, model: TINY, backend: "wasm", backendPreference: undefined }]);
    const es = await entries();
    expect(es.length).toBeGreaterThan(0);
    for (const e of es) expect(e.backendDetail).not.toHaveProperty("backendPreference");
  });

  it("a pre-load marker for a WebGPU variant records webgpu", async () => {
    const h = makeRunner();
    h.runner.enqueue(c1, ["whisper-tiny.en@webgpu"]);
    const seen: (string | null)[] = [];
    h.engine.onLoad = async () => void seen.push((await getInProgress())?.backend ?? null);
    await runToIdle(h.runner);
    expect(seen).toEqual(["webgpu"]);
    expect(h.engine.backend).toBe("webgpu");
  });
});
