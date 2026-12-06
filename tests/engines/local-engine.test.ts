import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError, LOAD_TIMEOUT_MS, LocalEngine } from "../../src/engines/local/local-engine";
import { OOM_PATTERN } from "../../src/engines/local/protocol";
import { CLIP_TOO_LONG } from "../../src/log/schema";
import type { LocalVariant } from "../../src/models/variant";

const TINY_WASM: LocalVariant = { model: "whisper-tiny.en", backend: "wasm" };
const TINY_GPU: LocalVariant = { model: "whisper-tiny.en", backend: "webgpu" };

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessageerror: ((e: Event) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  constructor(readonly url: URL | string = "") {
    FakeWorker.instances.push(this);
  }
  postMessage(msg: unknown): void {
    this.posted.push(msg);
  }
  terminate(): void {
    this.terminated = true;
  }
}

/** Lets the engine reach its postMessage without advancing fake time. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  FakeWorker.instances = [];
  vi.useFakeTimers();
  vi.stubGlobal("Worker", FakeWorker);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LocalEngine load timeout", () => {
  it("rejects with a timeout and resets the worker when a load never finishes", async () => {
    const engine = new LocalEngine();
    const result = engine.load(TINY_WASM).catch((err: unknown) => err);
    await flush();
    expect(FakeWorker.instances[0]?.posted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS - 1);
    expect(FakeWorker.instances[0]?.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const err = await result;
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).kind).toBe("timeout");
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(engine.loadedModel).toBeNull();
    expect(LOAD_TIMEOUT_MS).toBe(1800000);
  });

  it("a load that finishes in time clears the timer", async () => {
    const engine = new LocalEngine();
    const result = engine.load(TINY_WASM);
    await flush();
    expect(FakeWorker.instances[0]?.posted).toHaveLength(1);
    const worker = FakeWorker.instances[0];
    const { reqId } = worker?.posted[0] as { reqId: number };
    worker?.onmessage?.({ data: { type: "loaded", reqId, loadMs: 42 } } as MessageEvent);
    await expect(result).resolves.toEqual({ loadMs: 42 });
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS * 2);
    expect(worker?.terminated).toBe(false);
    expect(engine.loadedModel).toBe("whisper-tiny.en");
  });
});

function stubGpu(): void {
  vi.stubGlobal("navigator", {
    gpu: { requestAdapter: async () => ({ features: { has: () => false }, info: { vendor: "test" } }) },
  });
}

function stubNoGpu(): void {
  vi.stubGlobal("navigator", {});
}

type Posted = { type: string; reqId: number; device?: string; dtype?: Record<string, string>; family?: string; numThreads?: number };

function latestWorker(): FakeWorker {
  const w = FakeWorker.instances[FakeWorker.instances.length - 1];
  if (!w) throw new Error("No worker");
  return w;
}

/** Answers the engine's latest request to the newest fake worker. */
function reply(msg: Record<string, unknown>): void {
  const w = latestWorker();
  const { reqId } = w.posted[w.posted.length - 1] as Posted;
  w.onmessage?.({ data: { ...msg, reqId } } as MessageEvent);
}

async function loadOn(engine: LocalEngine, variant: LocalVariant): Promise<{ loadMs: number }> {
  const p = engine.load(variant);
  await flush();
  reply({ type: "loaded", loadMs: 7 });
  return p;
}

const loadPosts = (): Posted[] =>
  FakeWorker.instances.flatMap((w) => w.posted as Posted[]).filter((m) => m.type === "load");

describe("LocalEngine clip limits", () => {
  const MOON_WASM: LocalVariant = { model: "moonshine-tiny", backend: "wasm" };

  it("rejects a clip longer than the family's limit as a skipped run without sending it to the worker", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, MOON_WASM);
    const sent = (): number => (FakeWorker.instances.flatMap((w) => w.posted as Posted[]).filter((m) => m.type === "transcribe")).length;
    const err = await engine.transcribe(new Float32Array(16000), { durationMs: 31000, timeoutMs: 1000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).kind).toBe("other");
    expect((err as EngineError).message.startsWith(CLIP_TOO_LONG)).toBe(true);
    expect((err as EngineError).message).toMatch(/30 s/);
    expect(sent()).toBe(0);
    expect(engine.loadedVariant).toBe("moonshine-tiny@wasm");
  });

  it("sends a clip at the limit to the worker", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, MOON_WASM);
    const p = engine.transcribe(new Float32Array(16000), { durationMs: 30000, timeoutMs: 1000 });
    await flush();
    const posted = latestWorker().posted[latestWorker().posted.length - 1] as Posted & { options?: Record<string, unknown> };
    expect(posted.type).toBe("transcribe");
    expect(posted.options).toEqual({ max_new_tokens: 195 });
    reply({ type: "result", text: "hello", generateMs: 5 });
    await expect(p).resolves.toMatchObject({ text: "hello" });
  });
});

describe("LocalEngine variants", () => {
  it("loads on the backend the variant names; the same variant is not reloaded", async () => {
    stubGpu();
    const engine = new LocalEngine();
    await expect(loadOn(engine, TINY_GPU)).resolves.toEqual({ loadMs: 7 });
    expect(engine.backend).toBe("webgpu");
    expect(engine.loadedVariant).toBe("whisper-tiny.en@webgpu");
    expect(loadPosts()).toHaveLength(1);
    expect(loadPosts()[0]?.device).toBe("webgpu");
    expect(loadPosts()[0]?.family).toBe("whisper");
    await expect(engine.load(TINY_GPU)).resolves.toEqual({ loadMs: 0 });
    expect(loadPosts()).toHaveLength(1);
  });

  it("the same model on the other backend is a different variant and is reloaded with its dtype", async () => {
    stubGpu();
    const engine = new LocalEngine();
    await loadOn(engine, TINY_GPU);
    const p = engine.load(TINY_WASM);
    await flush();
    const loads = loadPosts();
    expect(loads).toHaveLength(2);
    expect(loads[1]?.device).toBe("wasm");
    expect(loads[1]?.dtype).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
    expect(loads[0]?.dtype).not.toEqual(loads[1]?.dtype);
    reply({ type: "loaded", loadMs: 9 });
    await expect(p).resolves.toEqual({ loadMs: 9 });
    expect(engine.backend).toBe("wasm");
    expect(engine.loadedVariant).toBe("whisper-tiny.en@wasm");
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(FakeWorker.instances[1]?.terminated).toBe(false);
  });

  it("a load error of kind other terminates the worker and the next load spawns a new one", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    const p = engine.load(TINY_WASM).catch((e: unknown) => e);
    await flush();
    reply({ type: "error", kind: "other", message: "boom" });
    const err = await p;
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).kind).toBe("other");
    expect((err as EngineError).message).toBe("boom");
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(engine.loadedModel).toBeNull();
    expect(engine.loadedVariant).toBeNull();
    await loadOn(engine, TINY_WASM);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[1]?.terminated).toBe(false);
    expect(engine.loadedModel).toBe("whisper-tiny.en");
  });

  it("a std::bad_alloc error is reported as oom", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    const p = engine.load(TINY_WASM).catch((e: unknown) => e);
    await flush();
    const w = latestWorker();
    vi.stubGlobal(
      "ErrorEvent",
      class extends Event {
        message = "std::bad_alloc";
      },
    );
    w.onerror?.(new (globalThis as unknown as { ErrorEvent: new (t: string) => Event }).ErrorEvent("error"));
    const err = await p;
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).kind).toBe("oom");
    expect(w.terminated).toBe(true);
    expect(OOM_PATTERN.test("std::bad_alloc")).toBe(true);
    expect(OOM_PATTERN.test("memory access out of bounds")).toBe(true);
  });

  it("a failed load leaves no model or variant loaded", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, TINY_WASM);
    expect(engine.loadedVariant).toBe("whisper-tiny.en@wasm");
    const p = engine.load({ model: "whisper-base.en", backend: "wasm" }).catch((e: unknown) => e);
    await flush();
    reply({ type: "error", kind: "other", message: "fail" });
    await p;
    expect(engine.loadedModel).toBeNull();
    expect(engine.loadedVariant).toBeNull();
  });

  it("unload terminates the worker and clears the model", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, TINY_WASM);
    await engine.unload();
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(engine.loadedModel).toBeNull();
    expect(FakeWorker.instances[0]?.posted).toHaveLength(1);
  });

  it("a WASM variant on a WebGPU machine loads on wasm", async () => {
    stubGpu();
    const engine = new LocalEngine();
    await loadOn(engine, { model: "whisper-base.en", backend: "wasm" });
    expect(engine.backend).toBe("wasm");
  });

  it("a WebGPU variant without WebGPU rejects as unsupported and posts nothing", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    const err = await engine.load(TINY_GPU).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).kind).toBe("unsupported");
    expect((err as EngineError).message).toMatch(/^WebGPU is not available: /);
    expect(FakeWorker.instances).toHaveLength(0);
    expect(engine.loadedModel).toBeNull();
  });

  it("an unavailable WebGPU variant leaves no model loaded on the old backend", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, TINY_WASM);
    expect(engine.backend).toBe("wasm");
    const p = engine.load(TINY_GPU).catch((e: unknown) => e);
    await flush();
    expect(((await p) as EngineError).kind).toBe("unsupported");
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(engine.loadedModel).toBeNull();
    expect(engine.loadedVariant).toBeNull();
  });
});

describe("LocalEngine worker routing", () => {
  const PARAKEET_WASM: LocalVariant = { model: "parakeet-tdt-0.6b-v3", backend: "wasm" };
  const urlOf = (i: number): string => String(FakeWorker.instances[i]?.url);

  it("runs a Parakeet model in the Parakeet worker", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, PARAKEET_WASM);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(urlOf(0)).toContain("parakeet.worker");
    expect(loadPosts()[0]).toMatchObject({ family: "parakeet", dtype: { encoder_model: "int8", decoder_model_merged: "int8" } });
  });

  it("runs the other families in the transformers.js worker", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, TINY_WASM);
    expect(urlOf(0)).toContain("local.worker");
  });

  it("terminates the worker and starts the other runtime's worker when the family changes", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, TINY_WASM);
    await loadOn(engine, PARAKEET_WASM);
    expect(FakeWorker.instances[0]?.terminated).toBe(true);
    expect(urlOf(1)).toContain("parakeet.worker");
    await loadOn(engine, TINY_WASM);
    expect(FakeWorker.instances[1]?.terminated).toBe(true);
    expect(urlOf(2)).toContain("local.worker");
  });

  it("reports one WASM thread for Parakeet and the configured threads for the other families", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 8 });
    vi.stubGlobal("crossOriginIsolated", true);
    const engine = new LocalEngine();
    await loadOn(engine, TINY_WASM);
    expect(engine.threads).toBe(4);
    expect(loadPosts().at(-1)).toMatchObject({ numThreads: 4 });
    await loadOn(engine, PARAKEET_WASM);
    expect(engine.threads).toBe(1);
    expect(loadPosts().at(-1)).toMatchObject({ numThreads: 1 });
  });

  it("rejects a Parakeet clip over 30 s without sending it to the worker", async () => {
    stubNoGpu();
    const engine = new LocalEngine();
    await loadOn(engine, PARAKEET_WASM);
    const err = await engine.transcribe(new Float32Array(16000), { durationMs: 30001, timeoutMs: 1000 }).catch((e: unknown) => e);
    expect((err as EngineError).message.startsWith(CLIP_TOO_LONG)).toBe(true);
    expect(FakeWorker.instances.flatMap((w) => w.posted as Posted[]).filter((m) => m.type === "transcribe")).toHaveLength(0);
  });
});
