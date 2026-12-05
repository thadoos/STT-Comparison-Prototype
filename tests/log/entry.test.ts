import { describe, expect, it } from "vitest";
import { buildEntry, withReference, type BuildEntryInput } from "../../src/log/entry";
import { isValidTags, type DeviceInfo } from "../../src/log/schema";
import { DEFAULT_TAGS, type Clip } from "../../src/types";

const device: DeviceInfo = {
  userAgent: "ua", platform: "p", memoryGb: 8, cores: 4, webgpu: true, gpuAdapter: null, storagePersisted: false,
};

function makeClip(index = 1, referenceText = "turn on the light"): Clip {
  return {
    id: "c1", sessionId: "s1", index, createdAt: "2026-12-05T00:00:00Z", wav: new Blob([new Uint8Array(4)]),
    stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: true, noiseSuppression: null, autoGainControl: false, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText, tags: { ...DEFAULT_TAGS }, models: [],
  };
}

function makeInput(over: Partial<BuildEntryInput> = {}): BuildEntryInput {
  return {
    sessionId: "s1", clip: makeClip(), model: "whisper-tiny.en", engine: "whisper-local", backend: "wasm",
    backendDetail: { dtype: null, threads: 4, crossOriginIsolated: true, processing: null },
    mode: "replay", device,
    run: { batchId: "b", order: 0, clipIndex: 1, warmup: false, concurrentRecording: false, timestamp: "t" },
    events: [], finalText: "turn on the light",
    timings: { firstTextMs: null, processingMs: 500, generateMs: 400, modelLoadMs: 10, modelLoad: "cached" },
    output: { interimCount: 0, revisions: 0, confidence: null, suspectEmpty: false },
    error: null, modelVersion: "rev1",
    ...over,
  };
}

describe("buildEntry", () => {
  it("computes rtf = 500/2000 = 0.25", () => {
    expect(buildEntry(makeInput()).timings.rtf).toBe(0.25);
  });
  it("sets rtf null for live-only", () => {
    expect(buildEntry(makeInput({ mode: "live-only" })).timings.rtf).toBeNull();
  });
  it("sets rtf null on error", () => {
    expect(buildEntry(makeInput({ error: { kind: "other", message: "x" } })).timings.rtf).toBeNull();
  });
  it("sets accuracy null when reference empty", () => {
    const e = buildEntry(makeInput({ clip: makeClip(1, "") }));
    expect(e.accuracy.wer).toBeNull();
  });
  it("sets suspectEmpty from final text", () => {
    expect(buildEntry(makeInput({ finalText: "" })).output.suspectEmpty).toBe(true);
  });
  it("withReference recomputes wer", () => {
    const e = buildEntry(makeInput({ clip: makeClip(1, "") }));
    const r = withReference(e, "turn on the lamp");
    expect(r.referenceText).toBe("turn on the lamp");
    expect(r.accuracy.wer).toBe(0.25);
  });
  it("audio.file is clip-007.wav for index 7", () => {
    expect(buildEntry(makeInput({ clip: makeClip(7) })).audio.file).toBe("clip-007.wav");
  });
  it("entry JSON has exactly the 13.1 top-level keys", () => {
    const keys = Object.keys(JSON.parse(JSON.stringify(buildEntry(makeInput())))).sort();
    expect(keys).toEqual(
      ["schemaVersion", "sessionId", "clipId", "source", "tags", "engine", "model", "backend", "backendDetail", "mode",
        "device", "capture", "audio", "run", "referenceText", "events", "finalText", "timings", "output", "accuracy",
        "error", "versions"].sort(),
    );
  });
  it("fills versions", () => {
    const v = buildEntry(makeInput()).versions;
    expect(v.model).toBe("rev1");
    expect(v.app).toBeTruthy();
    expect(v.normaliser).toBeTruthy();
  });
});

describe("isValidTags", () => {
  it("rejects condition mild", () => {
    expect(isValidTags({ condition: "mild", type: "command", note: "" })).toBe(false);
  });
  it("accepts defaults", () => {
    expect(isValidTags(DEFAULT_TAGS)).toBe(true);
  });
  it("rejects non-objects", () => {
    expect(isValidTags(null)).toBe(false);
  });
});
