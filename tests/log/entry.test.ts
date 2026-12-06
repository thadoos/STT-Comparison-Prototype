import { describe, expect, it } from "vitest";
import { buildEntry, syncWithClip, withReference, withWerPunct, type BuildEntryInput } from "../../src/log/entry";
import { isLocalEngine, isValidTags, type DeviceInfo, type LogEntry } from "../../src/log/schema";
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
    sessionId: "s1", clip: makeClip(), model: "whisper-tiny.en", engine: "local", backend: "wasm",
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
    expect(r.accuracy.werPunct).toBe(0.25);
  });
  it("withReference recomputes werPunct, which counts punctuation", () => {
    const e = buildEntry(makeInput({ clip: makeClip(1, ""), finalText: "what time is it" }));
    expect(e.accuracy.werPunct).toBeNull();
    const r = withReference(e, "What time is it?");
    expect(r.accuracy.wer).toBe(0);
    expect(r.accuracy.werPunct).toBeCloseTo(1 / 5);
  });
  it("withWerPunct fills an old entry lacking it and keeps current entries", () => {
    const e = buildEntry(makeInput({ clip: makeClip(1, "What time is it?"), finalText: "what time is it" }));
    expect(withWerPunct(e)).toBe(e);
    const { werPunct: _drop, ...oldAccuracy } = e.accuracy;
    const old = { ...e, accuracy: oldAccuracy } as unknown as LogEntry;
    expect(withWerPunct(old).accuracy.werPunct).toBeCloseTo(1 / 5);
    expect(old.accuracy).not.toHaveProperty("werPunct");
  });
  it("audio.file is clip-007-<first 8 chars of the clip id>.wav for index 7", () => {
    const clip = { ...makeClip(7), id: "0123abcd-ef45-6789-0000-111122223333" };
    expect(buildEntry(makeInput({ clip })).audio.file).toBe("clip-007-0123abcd.wav");
  });
  it("entry JSON has exactly the 13.1 top-level keys", () => {
    const keys = Object.keys(JSON.parse(JSON.stringify(buildEntry(makeInput())))).sort();
    expect(keys).toEqual(
      ["schemaVersion", "sessionId", "clipId", "source", "tags", "engine", "family", "model", "backend", "backendDetail", "mode",
        "device", "capture", "audio", "run", "referenceText", "events", "finalText", "timings", "output", "accuracy",
        "error", "versions"].sort(),
    );
  });
  it("logs the model family for local runs and omits it for Web Speech", () => {
    expect(buildEntry(makeInput()).family).toBe("whisper");
    const live = buildEntry(makeInput({ model: "web-speech", engine: "web-speech" }));
    expect(live).not.toHaveProperty("family");
  });
  it("builds an entry for a model id this build does not know, without a family", () => {
    const unknown = makeInput({ model: "gone-model" as never });
    expect(() => buildEntry(unknown)).not.toThrow();
    expect(buildEntry(unknown)).not.toHaveProperty("family");
  });
  it("treats the legacy engine value whisper-local as local", () => {
    expect(isLocalEngine({ engine: "local" })).toBe(true);
    expect(isLocalEngine({ engine: "whisper-local" })).toBe(true);
    expect(isLocalEngine({ engine: "web-speech" })).toBe(false);
  });
  it("fills versions", () => {
    const v = buildEntry(makeInput()).versions;
    expect(Object.keys(v).sort()).toEqual(["app", "model", "normaliser", "onnxruntime", "transformers"]);
    expect(v.model).toBe("rev1");
    expect(v.app).toMatch(/^\d+\.\d+\.\d+\+([0-9a-f]{7}(-dirty)?|unknown)$/);
    expect(v.transformers).toBe("4.3.2");
    expect(v.onnxruntime).toBe("1.31.0-dev.20260914-8d85527a0");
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

describe("warm-up overrides", () => {
  const warmAudio = { durationMs: 1000, peak: 0, clipped: false, tooQuiet: true, file: "" };
  const warmRun = { batchId: "b", order: 0, clipIndex: 0, warmup: true, concurrentRecording: false, timestamp: "t" };

  it("uses the audio and reference overrides: accuracy null, rtf over 1 s", () => {
    const e = buildEntry(makeInput({ audio: warmAudio, referenceText: "", run: warmRun }));
    expect(e.audio).toEqual(warmAudio);
    expect(e.referenceText).toBe("");
    expect(e.accuracy).toEqual({ wer: null, werPunct: null, subs: null, dels: null, ins: null, cer: null, exactMatch: null });
    expect(e.timings.rtf).toBe(0.5);
  });

  it("withReference leaves warm-up entries unchanged", () => {
    const e = buildEntry(makeInput({ audio: warmAudio, referenceText: "", run: warmRun }));
    expect(withReference(e, "turn on the light")).toBe(e);
  });

  it("syncWithClip syncs tags but not the reference of warm-up entries", () => {
    const e = buildEntry(makeInput({ audio: warmAudio, referenceText: "", run: warmRun }));
    const clip = { ...makeClip(), tags: { condition: "noisy" as const, type: "sentence" as const, note: "x" } };
    const synced = syncWithClip(e, clip);
    expect(synced.referenceText).toBe("");
    expect(synced.accuracy.wer).toBeNull();
    expect(synced.tags).toEqual(clip.tags);
  });

  it("syncWithClip updates the reference of measured entries and returns the same object when unchanged", () => {
    const e = buildEntry(makeInput());
    expect(syncWithClip(e, makeClip())).toBe(e);
    const synced = syncWithClip(e, makeClip(1, "turn on the lamp"));
    expect(synced.referenceText).toBe("turn on the lamp");
    expect(synced.accuracy.wer).toBe(0.25);
  });
});
