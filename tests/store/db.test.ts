import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { DeviceInfo } from "../../src/log/schema";
import { buildEntry } from "../../src/log/entry";
import { toResultsJson } from "../../src/log/export";
import { parseResults, planImport } from "../../src/log/import";
import {
  type InProgress, addEntry, clearAll, deleteClip, getInProgress, importResults, listClips, listEntries, putClip, recoverCrash, setInProgress,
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

function marker(over: Partial<InProgress> = {}): InProgress {
  return {
    sessionId: "s1", clipId: "a", model: "whisper-base.en", batchId: "b1", order: 2, clipIndex: 3,
    backend: "webgpu", startedAt: "2026-12-05T01:00:00Z", phase: "run",
    dtype: { encoder_model: "fp32", decoder_model_merged: "q4" }, threads: null, crossOriginIsolated: true,
    modelLoad: "none", modelLoadMs: null,
    ...over,
  };
}

function entryFor(clip: Clip) {
  return buildEntry({
    sessionId: clip.sessionId, clip, model: "whisper-tiny.en", engine: "local", backend: "wasm",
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
  const at = (clip: Clip, timestamp: string) => {
    const e = entryFor(clip);
    return { ...e, run: { ...e.run, timestamp } };
  };

  it("lists entries by run time, not insert order", async () => {
    const clip = makeClip("a", 1);
    await addEntry(at(clip, "2026-02-02T00:00:00.000Z"));
    await addEntry(at(clip, "2026-01-01T00:00:00.000Z"));
    expect((await listEntries()).map((x) => x.entry.run.timestamp)).toEqual([
      "2026-01-01T00:00:00.000Z",
      "2026-02-02T00:00:00.000Z",
    ]);
  });

  it("imports clips and entries together", async () => {
    const clip: Clip = { ...makeClip("a", 1), wav: null };
    await importResults([clip], [at(clip, "2026-01-01T00:00:00.000Z")]);
    expect(await listClips()).toEqual([clip]);
    expect(await listEntries()).toHaveLength(1);
  });

  it("restores a deleted imported clip", async () => {
    const source = makeClip("a", 1);
    const file = parseResults(toResultsJson([source], [at(source, "2026-01-01T00:00:00.000Z")]));
    const run = async () => {
      const plan = planImport(file, await listClips(), (await listEntries()).map((x) => x.entry), "wasm");
      await importResults(plan.clips, plan.entries);
    };
    await run();
    await deleteClip("a");
    await run();
    expect((await listClips()).map((c) => c.id)).toEqual(["a"]);
    expect(await listEntries()).toHaveLength(1);
  });

  it("putClip/listClips round-trip preserves Blob size", async () => {
    await putClip(makeClip("b", 2));
    await putClip(makeClip("a", 1));
    const clips = await listClips();
    expect(clips.map((c) => c.id)).toEqual(["a", "b"]);
    expect(clips[0]?.wav?.size).toBe(100);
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
    await setInProgress(marker());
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

  it("recoverCrash uses the marker's engine settings and load attribution for a measured run", async () => {
    await putClip(makeClip("a", 3));
    await setInProgress(marker({ modelLoad: "cold", modelLoadMs: 4321 }));
    const e = await recoverCrash(device);
    expect(e?.backendDetail).toEqual({
      dtype: { encoder_model: "fp32", decoder_model_merged: "q4" }, threads: null, crossOriginIsolated: true, processing: null,
    });
    expect(e?.run.warmup).toBe(false);
    expect(e?.timings.modelLoad).toBe("cold");
    expect(e?.timings.modelLoadMs).toBe(4321);
    expect(e?.referenceText).toBe("hello");
  });

  it("recoverCrash names the load phase and logs no load attribution", async () => {
    await putClip(makeClip("a", 3));
    await setInProgress(marker({ phase: "load", dtype: null, modelLoad: "none" }));
    const e = await recoverCrash(device);
    expect(e?.error?.message).toBe("Page closed or crashed while loading the model (likely out of memory)");
    expect(e?.run.warmup).toBe(false);
    expect(e?.timings.modelLoad).toBe("none");
    expect(e?.timings.modelLoadMs).toBeNull();
    expect(e?.backendDetail.dtype).toBeNull();
  });

  it("recoverCrash logs a warm-up crash as a warm-up entry", async () => {
    await putClip(makeClip("a", 3));
    await setInProgress(marker({ phase: "warmup" }));
    const e = await recoverCrash(device);
    expect(e?.error?.message).toBe("Page closed or crashed during the warm-up run (likely out of memory)");
    expect(e?.run.warmup).toBe(true);
    expect(e?.referenceText).toBe("");
    expect(e?.audio.durationMs).toBe(1000);
    expect(e?.accuracy.wer).toBeNull();
  });

  it("recoverCrash treats a marker without a phase as a measured run", async () => {
    await putClip(makeClip("a", 3));
    const { phase: _phase, ...legacy } = marker();
    void _phase;
    await setInProgress(legacy as InProgress);
    const e = await recoverCrash(device);
    expect(e?.error?.message).toBe("Page closed or crashed during this run (likely out of memory)");
    expect(e?.run.warmup).toBe(false);
  });

  it("recoverCrash returns null with no marker", async () => {
    expect(await recoverCrash(device)).toBeNull();
  });

  it("recoverCrash clears marker when clip is gone", async () => {
    await setInProgress(marker({ clipId: "gone" }));
    expect(await recoverCrash(device)).toBeNull();
    expect(await getInProgress()).toBeNull();
  });

  it("clearAll empties everything", async () => {
    const a = makeClip("a", 1);
    await putClip(a);
    await addEntry(entryFor(a));
    await setInProgress(marker());
    await clearAll();
    expect(await listClips()).toEqual([]);
    expect(await listEntries()).toEqual([]);
    expect(await getInProgress()).toBeNull();
  });
});
