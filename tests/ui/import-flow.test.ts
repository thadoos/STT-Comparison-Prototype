import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { toResultsJson } from "../../src/log/export";
import { createStore, type AppState } from "../../src/state/store";
import { clearAll } from "../../src/store/db";
import { DEFAULT_TAGS, type Clip } from "../../src/types";
import { importFile } from "../../src/ui/import-flow";

const clip: Clip = {
  id: "a", sessionId: "s1", index: 1, createdAt: "2026-12-05T00:00:00Z", wav: null,
  stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
  capture: { echoCancellation: null, noiseSuppression: null, autoGainControl: null, sampleRate: 16000, nativeSampleRate: 48000 },
  referenceText: "hello", tags: { ...DEFAULT_TAGS }, models: [],
};

beforeEach(async () => {
  await clearAll();
});

describe("importFile", () => {
  it("lets a deleted clip be edited again once it is imported", async () => {
    const store = createStore<AppState>({
      clips: [], entries: [], recording: false, queueRunning: false, liveActive: false, backendDetected: "wasm",
    } as unknown as AppState);
    const deleted = new Set(["a", "other"]);
    const message = await importFile(store, new File([toResultsJson([clip], [])], "r.json"), deleted);
    expect(message).toBe("Imported 1 clip and 0 results.");
    expect(store.get().clips.map((c) => c.id)).toEqual(["a"]);
    // Edits to ids in `deleted` are dropped (clip-actions), so the imported one must leave it.
    expect([...deleted]).toEqual(["other"]);
  });
});
