import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WhisperEngine } from "../../src/engines/whisper/whisper-engine";
import type { QueueRunner } from "../../src/queue/runner";
import { createStore, type AppState, type ModelState } from "../../src/state/store";
import { MODEL_IDS, type ModelId } from "../../src/types";

let releaseDelete: () => void = () => {};

vi.mock("../../src/ui/dialog", () => ({ confirmDialog: async () => true }));
vi.mock("../../src/device/device-info", () => ({
  requestPersistence: async () => false,
  storageEstimate: async () => null,
}));
vi.mock("../../src/models/cache", () => ({
  cachedState: async () => ({ cached: false, bytes: 0 }),
  deleteModel: () => new Promise<void>((resolve) => (releaseDelete = resolve)),
  deleteAllModels: () => new Promise<void>((resolve) => (releaseDelete = resolve)),
}));

const { createModelManager } = await import("../../src/ui/model-manager");

function setup() {
  const modelStates = {} as Record<ModelId, ModelState>;
  for (const id of MODEL_IDS) modelStates[id] = { cached: false, bytes: 0, downloading: null };
  const store = createStore({ backend: null, device: null, modelStates, storage: null } as unknown as AppState);
  const starts: number[] = [];
  const runner = { isRunning: false, start: () => starts.push(1) } as unknown as QueueRunner;
  const engine = { loadedModel: null, unload: async () => {} } as unknown as WhisperEngine;
  const manager = createModelManager({ store, engine, runner: () => runner, announce: () => {} });
  return { manager, starts };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  releaseDelete = () => {};
});

describe("model manager lock", () => {
  for (const [name, act] of [
    ["delete", (m: ReturnType<typeof setup>["manager"]) => m.remove("whisper-tiny.en")],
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
});
