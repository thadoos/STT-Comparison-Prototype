import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WhisperEngine } from "../../src/engines/whisper/whisper-engine";
import type { QueueRunner } from "../../src/queue/runner";
import { createStore, type AppState, type ModelState } from "../../src/state/store";
import { WHISPER_VARIANT_KEYS } from "../../src/models/variant";
import type { WhisperVariantKey } from "../../src/types";

let releaseDelete: () => void = () => {};

vi.mock("../../src/ui/dialog", () => ({ confirmDialog: async () => true }));
vi.mock("../../src/device/device-info", () => ({
  requestPersistence: async () => false,
  storageEstimate: async () => null,
}));
vi.mock("../../src/models/cache", () => ({
  cachedState: async () => ({ cached: false, bytes: 0 }),
  deleteFiles: () => new Promise<void>((resolve) => (releaseDelete = resolve)),
  deleteAllModels: () => new Promise<void>((resolve) => (releaseDelete = resolve)),
}));

const { createModelManager, otherVariant, variantDeleteFiles } = await import("../../src/ui/model-manager");

function setup() {
  const modelStates = {} as Record<WhisperVariantKey, ModelState>;
  for (const k of WHISPER_VARIANT_KEYS) modelStates[k] = { cached: false, bytes: 0, downloading: null };
  const store = createStore({
    backendDetected: null, device: null, modelStates, storage: null, liveActive: false, recording: false,
  } as unknown as AppState);
  const starts: number[] = [];
  const runner = { isRunning: false, start: () => starts.push(1) } as unknown as QueueRunner;
  const engine = { loadedVariant: null, unload: async () => {} } as unknown as WhisperEngine;
  const manager = createModelManager({ store, engine, runner: () => runner, announce: () => {} });
  return { manager, starts, store };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  releaseDelete = () => {};
});

describe("model manager lock", () => {
  for (const [name, act] of [
    ["delete", (m: ReturnType<typeof setup>["manager"]) => m.remove("whisper-tiny.en@wasm")],
    ["delete all", (m: ReturnType<typeof setup>["manager"]) => m.removeAll()],
  ] as const) {
    it(`defers the runner until ${name} finishes`, async () => {
      const { manager, starts } = setup();
      const done = act(manager);
      await flush();
      expect(manager.blockedReason()).toMatch(/being deleted/);
      manager.startRunner();
      expect(starts).toHaveLength(0);
      releaseDelete();
      await done;
      expect(manager.blockedReason()).toBeNull();
      expect(starts).toHaveLength(1);
    });
  }

  it("starts the runner at once when nothing is locked", () => {
    const { manager, starts } = setup();
    manager.startRunner();
    expect(starts).toHaveLength(1);
  });

  it("blocks model actions and defers the runner while Live is active", () => {
    const { manager, starts, store } = setup();
    store.set({ liveActive: true });
    expect(manager.blockedReason()).toMatch(/Live/);
    manager.startRunner();
    expect(starts).toHaveLength(0);
    store.set({ liveActive: false });
    expect(manager.blockedReason()).toBeNull();
    expect(starts).toHaveLength(1);
  });
});

describe("blockedReason", () => {
  it("blocks while recording", () => {
    const { manager, store } = setup();
    store.set({ recording: true });
    expect(manager.blockedReason()).toMatch(/recording/);
    store.set({ recording: false });
    expect(manager.blockedReason()).toBeNull();
  });
});

describe("variant deletion", () => {
  it("pairs each variant with the same model on the other backend", () => {
    expect(otherVariant("whisper-tiny.en@wasm")).toBe("whisper-tiny.en@webgpu");
    expect(otherVariant("whisper-tiny.en@webgpu")).toBe("whisper-tiny.en@wasm");
  });

  it("keeps the shared files while the other backend is downloaded", () => {
    const files = variantDeleteFiles("whisper-tiny.en@wasm", true, false);
    expect(files).toEqual(["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]);
  });

  it("removes every file of the variant when the other backend is not downloaded", () => {
    const files = variantDeleteFiles("whisper-tiny.en@webgpu", false, false);
    expect(files).toContain("onnx/encoder_model.onnx");
    expect(files).toContain("onnx/decoder_model_merged_q4.onnx");
    expect(files).toContain("config.json");
    expect(files).toContain("tokenizer.json");
    expect(files).not.toContain("onnx/encoder_model_quantized.onnx");
  });

  it("follows shader-f16 for the WebGPU files of large models", () => {
    expect(variantDeleteFiles("whisper-medium.en@webgpu", true, true)).toEqual([
      "onnx/encoder_model_fp16.onnx",
      "onnx/decoder_model_merged_q4.onnx",
    ]);
    expect(variantDeleteFiles("whisper-medium.en@webgpu", true, false)).toContain("onnx/encoder_model_q4.onnx");
  });
});

describe("offeredVariants", () => {
  it("offers downloaded variants on available backends, then Web Speech", async () => {
    const { offeredVariants } = await import("../../src/ui/model-select");
    const modelStates = {} as Record<WhisperVariantKey, ModelState>;
    for (const k of WHISPER_VARIANT_KEYS) modelStates[k] = { cached: k.startsWith("whisper-tiny.en"), bytes: 0, downloading: null };
    const gpu = { backend: "webgpu", reason: "", hasShaderF16: false, adapterInfo: null } as const;
    const noGpu = { backend: "wasm", reason: "No WebGPU adapter", hasShaderF16: false, adapterInfo: null } as const;
    expect(offeredVariants({ modelStates, backendDetected: gpu, webSpeechSupported: true })).toEqual([
      "whisper-tiny.en@webgpu",
      "whisper-tiny.en@wasm",
      "web-speech",
    ]);
    expect(offeredVariants({ modelStates, backendDetected: noGpu, webSpeechSupported: false })).toEqual(["whisper-tiny.en@wasm"]);
  });
});
