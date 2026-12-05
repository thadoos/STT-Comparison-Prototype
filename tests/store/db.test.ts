import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeviceInfo } from "../../src/log/schema";
import { buildEntry } from "../../src/log/entry";
import {
  addEntry, clearAll, deleteClip, getInProgress, listClips, listEntries, putClip, recoverCrash, setInProgress,
} from "../../src/store/db";
import { DEFAULT_TAGS, type Clip } from "../../src/types";

const device: DeviceInfo = {
  userAgent: "ua", platform: "p", memoryGb: null, cores: null, webgpu: false, gpuAdapter: null, storagePersisted: false,
};

function makeClip(id: string, index: number): Clip {
  return {
    id, sessionId: "s1", index, createdAt: "2026-12-05T00:00:00Z", wav: new Blob([new Uint8Array(100)]),
    stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: null, noiseSuppression: null, autoGainControl: null, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText: "hello", tags: { ...DEFAULT_TAGS }, models: [],
  };
}

function entryFor(clip: Clip) {
  return buildEntry({
    sessionId: clip.sessionId, clip, model: "whisper-tiny.en", engine: "whisper-local", backend: "wasm",
    backendDetail: { dtype: null, threads: null, crossOriginIsolated: false, processing: null },
    mode: "replay", device,
    run: { batchId: "b", order: 0, clipIndex: clip.index, warmup: false, concurrentRecording: false, timestamp: "t" },
    events: [], finalText: "hello",
    timings: { firstTextMs: null, processingMs: 10, generateMs: null, modelLoadMs: null, modelLoad: "cached" },
    output: { interimCount: 0, revisions: 0, confidence: null, suspectEmpty: false },
    error: null, modelVersion: "",
  });
}

beforeEach(async () => {
  await clearAll();
});

describe("db", () => {
  it("putClip/listClips round-trip preserves Blob size", async () => {
    await putClip(makeClip("b", 2));
    await putClip(makeClip("a", 1));
    const clips = await listClips();
    expect(clips.map((c) => c.id)).toEqual(["a", "b"]);
    expect(clips[0]?.wav.size).toBe(100);
  });

  it("deleteClip removes its entries", async () => {
    const a = makeClip("a", 1);
    const b = makeClip("b", 2);
    await putClip(a);
    await putClip(b);
    await addEntry(entryFor(a));
    await addEntry(entryFor(b));
    await deleteClip("a");
    const entries = await listEntries();
    expect(entries.map((e) => e.entry.clipId)).toEqual(["b"]);
    expect((await listClips()).map((c) => c.id)).toEqual(["b"]);
  });

  it("recoverCrash writes a crash entry and clears the marker", async () => {
    await putClip(makeClip("a", 3));
    await setInProgress({
      sessionId: "s1", clipId: "a", model: "whisper-base.en", batchId: "b1", order: 2, clipIndex: 3,
      backend: "webgpu", startedAt: "2026-12-05T01:00:00Z",
    });
    const e = await recoverCrash(device);
    expect(e?.error).toEqual({ kind: "crash", message: "Page closed or crashed during this run (likely out of memory)" });
    expect(e?.model).toBe("whisper-base.en");
    expect(e?.backend).toBe("webgpu");
    expect(e?.run.timestamp).toBe("2026-12-05T01:00:00Z");
    expect(e?.timings.rtf).toBeNull();
    expect(await getInProgress()).toBeNull();
    const entries = await listEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.entry.error?.kind).toBe("crash");
  });

  it("recoverCrash returns null with no marker", async () => {
    expect(await recoverCrash(device)).toBeNull();
  });

  it("recoverCrash clears marker when clip is gone", async () => {
    await setInProgress({
      sessionId: "s1", clipId: "gone", model: "whisper-base.en", batchId: "b1", order: 0, clipIndex: 1,
      backend: "wasm", startedAt: "t",
    });
    expect(await recoverCrash(device)).toBeNull();
    expect(await getInProgress()).toBeNull();
  });

  it("clearAll empties everything", async () => {
    const a = makeClip("a", 1);
    await putClip(a);
    await addEntry(entryFor(a));
    await setInProgress({
      sessionId: "s1", clipId: "a", model: "whisper-base.en", batchId: "b", order: 0, clipIndex: 1, backend: "wasm", startedAt: "t",
    });
    await clearAll();
    expect(await listClips()).toEqual([]);
    expect(await listEntries()).toEqual([]);
    expect(await getInProgress()).toBeNull();
  });
});
