import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import { unprocessedRuns, variantsToRun } from "../../src/queue/pending";
import type { RunState } from "../../src/queue/runner";
import { DEFAULT_TAGS, type Clip, type LocalVariantKey, type ModelId, type VariantKey } from "../../src/types";

function makeClip(id: string, models: VariantKey[]): Clip {
  return {
    id, sessionId: "s1", index: 1, createdAt: "2026-12-05T00:00:00Z", wav: new Blob([new Uint8Array(4)]),
    stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: true, noiseSuppression: null, autoGainControl: false, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText: "", tags: { ...DEFAULT_TAGS }, models,
  };
}

function makeEntry(
  clipId: string,
  model: ModelId,
  warmup = false,
  backend: LogEntry["backend"] = "wasm",
): { key: number; entry: LogEntry } {
  return { key: 1, entry: { clipId, model, backend, run: { warmup } } as unknown as LogEntry };
}

const run = (clipId: string, variant: VariantKey): RunState => ({ clipId, variant, status: "queued", interimText: "" });
const TINY: LocalVariantKey = "whisper-tiny.en@wasm";
const BASE: LocalVariantKey = "whisper-base.en@wasm";

describe("unprocessedRuns", () => {
  it("returns replay models with no run and no entry", () => {
    const clip = makeClip("c1", ["web-speech", TINY, BASE]);
    expect(unprocessedRuns([clip], {}, [], "wasm")).toEqual([{ clip, variants: [TINY, BASE] }]);
  });

  it("skips models that have a run", () => {
    const clip = makeClip("c1", [TINY, BASE]);
    const runs = { [`c1:${TINY}`]: run("c1", TINY) };
    expect(unprocessedRuns([clip], runs, [], "wasm")).toEqual([{ clip, variants: [BASE] }]);
  });

  it("skips models that have a measured entry but not warm-up-only entries", () => {
    const clip = makeClip("c1", [TINY, BASE]);
    const entries = [makeEntry("c1", "whisper-tiny.en"), makeEntry("c1", "whisper-base.en", true)];
    expect(unprocessedRuns([clip], {}, entries, "wasm")).toEqual([{ clip, variants: [BASE] }]);
  });

  it("does not match entries of other clips", () => {
    const clip = makeClip("c1", [TINY]);
    expect(unprocessedRuns([clip], {}, [makeEntry("c2", "whisper-tiny.en")], "wasm")).toEqual([
      { clip, variants: [TINY] },
    ]);
  });

  it("omits clips with nothing left to run", () => {
    const done = makeClip("c1", [TINY]);
    const liveOnly = makeClip("c2", ["web-speech"]);
    const todo = makeClip("c3", [TINY]);
    const result = unprocessedRuns([done, liveOnly, todo], {}, [makeEntry("c1", "whisper-tiny.en")], "wasm");
    expect(result).toEqual([{ clip: todo, variants: [TINY] }]);
  });

  it("treats the same model on the other backend as a separate run", () => {
    const clip = makeClip("c1", ["whisper-tiny.en@webgpu", TINY]);
    const entries = [makeEntry("c1", "whisper-tiny.en", false, "webgpu")];
    expect(unprocessedRuns([clip], {}, entries, "wasm")).toEqual([{ clip, variants: [TINY] }]);
  });

  it("assigns older entries without a backend to the legacy backend", () => {
    const clip = makeClip("c1", ["whisper-tiny.en@webgpu", TINY]);
    const entries = [makeEntry("c1", "whisper-tiny.en", false, "n/a")];
    expect(unprocessedRuns([clip], {}, entries, "webgpu")).toEqual([{ clip, variants: [TINY] }]);
  });
});

describe("variantsToRun", () => {
  const models: LocalVariantKey[] = [TINY, BASE];

  it("returns only the models without a run or measured entry unless finished ones are included", () => {
    const entries = [makeEntry("c1", "whisper-tiny.en")];
    expect(variantsToRun("c1", models, {}, entries, "wasm", false)).toEqual([BASE]);
    expect(variantsToRun("c1", models, {}, entries, "wasm", true)).toEqual([TINY, BASE]);
  });

  it("treats a model with a run state as already run", () => {
    const runs = { [`c1:${BASE}`]: run("c1", BASE) };
    expect(variantsToRun("c1", models, runs, [], "wasm", false)).toEqual([TINY]);
  });

  it("ignores entries and runs of other clips and warm-up-only entries", () => {
    const entries = [makeEntry("c2", "whisper-tiny.en"), makeEntry("c1", "whisper-base.en", true)];
    expect(variantsToRun("c1", models, {}, entries, "wasm", false)).toEqual([TINY, BASE]);
  });
});
