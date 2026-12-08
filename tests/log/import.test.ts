import { describe, expect, it } from "vitest";
import { buildEntry, clipFileName } from "../../src/log/entry";
import { toResultsJson } from "../../src/log/export";
import { parseResults, planImport } from "../../src/log/import";
import type { LogEntry } from "../../src/log/schema";
import { DEFAULT_TAGS, type Clip } from "../../src/types";

const NOT_RESULTS = "This is not a results file. Use Export, then JSON, to make one.";
const DAMAGED = "The results file is damaged.";

function makeClip(id: string, index: number, over: Partial<Clip> = {}): Clip {
  return {
    id, sessionId: "s1", index, createdAt: "2026-12-05T00:00:00Z", wav: new Blob([new Uint8Array(4)]),
    stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: null, noiseSuppression: null, autoGainControl: null, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText: "hello", tags: { ...DEFAULT_TAGS }, models: ["whisper-tiny.en@wasm"],
    ...over,
  };
}

function entryFor(clip: Clip, timestamp = "2026-12-05T01:00:00.000Z", warmup = false): LogEntry {
  return buildEntry({
    sessionId: clip.sessionId, clip, model: "whisper-tiny.en", engine: "local", backend: "wasm",
    backendDetail: { dtype: null, threads: null, crossOriginIsolated: false, processing: null },
    mode: "replay",
    device: { userAgent: "ua", platform: "p", memoryGb: null, cores: null, webgpu: false, gpuAdapter: null, storagePersisted: false },
    run: { batchId: "b", order: 0, clipIndex: 0, warmup, concurrentRecording: false, timestamp },
    events: [], finalText: "hello",
    timings: { firstTextMs: null, processingMs: 10, generateMs: null, modelLoadMs: null, modelLoad: "cached" },
    output: { interimCount: 0, revisions: 0, confidence: null, suspectEmpty: false },
    error: null, modelVersion: "",
  });
}

const fileOf = (clips: Clip[], entries: LogEntry[]) => parseResults(toResultsJson(clips, entries));

describe("parseResults", () => {
  it("round-trips without audio", () => {
    const clip = makeClip("a", 1);
    const file = fileOf([clip], [entryFor(clip)]);
    expect(file.clips).toHaveLength(1);
    expect(file.clips[0]).not.toHaveProperty("wav");
    expect(file.entries).toEqual([entryFor(clip)]);
  });

  it("rejects other files", () => {
    for (const text of ["a,b", "PK\u0003\u0004", "[]", "{}", "null", '{"format":"stt-compare-results","version":2,"clips":[],"entries":[]}']) {
      expect(() => parseResults(text), text).toThrow(NOT_RESULTS);
    }
  });

  it("rejects a broken record", () => {
    const clip = makeClip("a", 1);
    const good = JSON.parse(toResultsJson([clip], [entryFor(clip)]));
    const broken = [
      { ...good, clips: [{ ...good.clips[0], stats: undefined }] },
      { ...good, clips: [null] },
      { ...good, clips: [{ ...good.clips[0], models: [1] }] },
      { ...good, entries: [good.entries[0], { ...good.entries[0], run: undefined }] },
      { ...good, entries: [{ ...good.entries[0], error: undefined }] },
    ];
    for (const file of broken) expect(() => parseResults(JSON.stringify(file))).toThrow(DAMAGED);
  });
});

describe("planImport", () => {
  it("numbers new clips after existing ones, without audio", () => {
    const plan = planImport(fileOf([makeClip("c", 3), makeClip("b", 1)], []), [makeClip("a", 4)], [], "wasm");
    expect(plan.clips.map((c) => [c.id, c.index, c.wav])).toEqual([["b", 5, null], ["c", 6, null]]);
  });

  it("keeps only models that have results", () => {
    const clip = makeClip("b", 1, { models: ["whisper-tiny.en@wasm", "whisper-base.en@wasm"] });
    const plan = planImport(fileOf([clip], [entryFor(clip)]), [], [], "wasm");
    expect(plan.clips[0]?.models).toEqual(["whisper-tiny.en@wasm"]);
  });

  it("adds nothing the second time", () => {
    const clip = makeClip("b", 1);
    const file = fileOf([clip], [entryFor(clip), entryFor(clip), entryFor(clip, "2026-12-05T01:00:00.000Z", true)]);
    const first = planImport(file, [], [], "wasm");
    expect(first.entries).toHaveLength(2);
    expect(planImport(file, first.clips, first.entries, "wasm")).toEqual({ clips: [], entries: [] });
    expect(planImport(fileOf([clip], [entryFor(clip)]), [clip], [entryFor(clip)], "wasm")).toEqual({ clips: [], entries: [] });
  });

  it("adds new runs to an existing clip with local labels, oldest first", () => {
    const local = makeClip("b", 7, { referenceText: "local words", tags: { ...DEFAULT_TAGS, note: "local" } });
    const remote = makeClip("b", 1, { referenceText: "other words" });
    const file = fileOf([remote], [entryFor(remote, "2026-02-02T00:00:00.000Z"), entryFor(remote, "2026-01-01T00:00:00.000Z")]);
    const plan = planImport(file, [local], [], "wasm");
    expect(plan.clips).toEqual([]);
    expect(plan.entries.map((e) => e.run.timestamp)).toEqual(["2026-01-01T00:00:00.000Z", "2026-02-02T00:00:00.000Z"]);
    expect(plan.entries[0]?.referenceText).toBe("local words");
    expect(plan.entries[0]?.tags.note).toBe("local");
    expect(plan.entries[0]?.audio.file).toBe(clipFileName(local));
  });

  it("clears the file name for imported clips", () => {
    const clip = makeClip("b", 1);
    const plan = planImport(fileOf([clip], [entryFor(clip)]), [], [], "wasm");
    expect(plan.entries[0]?.audio.file).toBe("");
  });

  it("skips entries with no clip", () => {
    const plan = planImport(fileOf([], [entryFor(makeClip("gone", 1))]), [], [], "wasm");
    expect(plan).toEqual({ clips: [], entries: [] });
  });
});
