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
