import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineError, LOAD_TIMEOUT_MS, WhisperEngine } from "../../src/engines/whisper/whisper-engine";

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessageerror: ((e: Event) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  constructor() {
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

describe("WhisperEngine load timeout", () => {
  it("rejects with a timeout and resets the worker when a load never finishes", async () => {
    const engine = new WhisperEngine();
    const result = engine.load("whisper-tiny.en").catch((err: unknown) => err);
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
    const engine = new WhisperEngine();
    const result = engine.load("whisper-tiny.en");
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

type Posted = { type: string; reqId: number; device?: string; dtype?: Record<string, string> };

function worker0(): FakeWorker {
  const w = FakeWorker.instances[0];
  if (!w) throw new Error("No worker");
  return w;
}

/** Answers the engine's latest request to the fake worker. */
function reply(msg: Record<string, unknown>): void {
  const w = worker0();
  const { reqId } = w.posted[w.posted.length - 1] as Posted;
  w.onmessage?.({ data: { ...msg, reqId } } as MessageEvent);
}

async function loadOn(engine: WhisperEngine, id: "whisper-tiny.en" | "whisper-base.en"): Promise<{ loadMs: number }> {
  const p = engine.load(id);
  await flush();
  reply({ type: "loaded", loadMs: 7 });
  return p;
}

const loadPosts = (): Posted[] => (worker0().posted as Posted[]).filter((m) => m.type === "load");

describe("WhisperEngine backend preference", () => {
  it("auto uses the detected backend; the same model and backend is not reloaded", async () => {
    stubGpu();
    const engine = new WhisperEngine();
    await expect(loadOn(engine, "whisper-tiny.en")).resolves.toEqual({ loadMs: 7 });
    expect(engine.backend).toBe("webgpu");
    expect(loadPosts()).toHaveLength(1);
    expect(loadPosts()[0]?.device).toBe("webgpu");
    await expect(engine.load("whisper-tiny.en")).resolves.toEqual({ loadMs: 0 });
    expect(loadPosts()).toHaveLength(1);
  });

  it("changing the preference reloads the same model on the other backend with its dtype", async () => {
    stubGpu();
    const engine = new WhisperEngine();
    await loadOn(engine, "whisper-tiny.en");
    engine.setBackendPreference("wasm");
    const p = engine.load("whisper-tiny.en");
    await flush();
    const loads = loadPosts();
    expect(loads).toHaveLength(2);
    expect(loads[1]?.device).toBe("wasm");
    expect(loads[1]?.dtype).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
    expect(loads[0]?.dtype).not.toEqual(loads[1]?.dtype);
    reply({ type: "loaded", loadMs: 9 });
    await expect(p).resolves.toEqual({ loadMs: 9 });
    expect(engine.backend).toBe("wasm");
    expect(engine.loadedModel).toBe("whisper-tiny.en");
  });

  it("forced WASM on a WebGPU machine loads on wasm", async () => {
    stubGpu();
    const engine = new WhisperEngine({ backendPreference: "wasm" });
    await loadOn(engine, "whisper-base.en");
    expect(engine.backend).toBe("wasm");
    expect(engine.backendPreference).toBe("wasm");
  });

  it("forced WebGPU without WebGPU rejects as unsupported and posts nothing", async () => {
    stubNoGpu();
    const engine = new WhisperEngine({ backendPreference: "webgpu" });
    const err = await engine.load("whisper-tiny.en").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).kind).toBe("unsupported");
    expect((err as EngineError).message).toMatch(/^WebGPU is not available in this browser or on this device: /);
    expect(FakeWorker.instances).toHaveLength(0);
    expect(engine.loadedModel).toBeNull();
  });

  it("a forced WebGPU that is unavailable leaves no model loaded on the old backend", async () => {
    stubNoGpu();
    const engine = new WhisperEngine();
    await loadOn(engine, "whisper-tiny.en");
    expect(engine.backend).toBe("wasm");
    engine.setBackendPreference("webgpu");
    const p = engine.load("whisper-tiny.en").catch((e: unknown) => e);
    await flush();
    reply({ type: "disposed" });
    expect(((await p) as EngineError).kind).toBe("unsupported");
    expect(engine.loadedModel).toBeNull();
    expect(engine.backend).toBeNull();
  });
});
