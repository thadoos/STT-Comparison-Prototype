import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import { unprocessedRuns } from "../../src/queue/pending";
import type { RunState } from "../../src/queue/runner";
import { DEFAULT_TAGS, type Clip, type ModelId } from "../../src/types";

function makeClip(id: string, models: ModelId[]): Clip {
  return {
    id, sessionId: "s1", index: 1, createdAt: "2026-12-05T00:00:00Z", wav: new Blob([new Uint8Array(4)]),
    stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: true, noiseSuppression: null, autoGainControl: false, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText: "", tags: { ...DEFAULT_TAGS }, models,
  };
}

function makeEntry(clipId: string, model: ModelId, warmup = false): { key: number; entry: LogEntry } {
  return { key: 1, entry: { clipId, model, run: { warmup } } as unknown as LogEntry };
}

const run = (clipId: string, model: ModelId): RunState => ({ clipId, model, status: "queued", interimText: "" });

describe("unprocessedRuns", () => {
  it("returns replay models with no run and no entry", () => {
    const clip = makeClip("c1", ["web-speech", "whisper-tiny.en", "whisper-base.en"]);
    expect(unprocessedRuns([clip], {}, [])).toEqual([{ clip, models: ["whisper-tiny.en", "whisper-base.en"] }]);
  });

  it("skips models that have a run", () => {
    const clip = makeClip("c1", ["whisper-tiny.en", "whisper-base.en"]);
    const runs = { "c1:whisper-tiny.en": run("c1", "whisper-tiny.en") };
    expect(unprocessedRuns([clip], runs, [])).toEqual([{ clip, models: ["whisper-base.en"] }]);
  });

  it("skips models that have a measured entry but not warm-up-only entries", () => {
    const clip = makeClip("c1", ["whisper-tiny.en", "whisper-base.en"]);
    const entries = [makeEntry("c1", "whisper-tiny.en"), makeEntry("c1", "whisper-base.en", true)];
    expect(unprocessedRuns([clip], {}, entries)).toEqual([{ clip, models: ["whisper-base.en"] }]);
  });

  it("does not match entries of other clips", () => {
    const clip = makeClip("c1", ["whisper-tiny.en"]);
    expect(unprocessedRuns([clip], {}, [makeEntry("c2", "whisper-tiny.en")])).toEqual([
      { clip, models: ["whisper-tiny.en"] },
    ]);
  });

  it("omits clips with nothing left to run", () => {
    const done = makeClip("c1", ["whisper-tiny.en"]);
    const liveOnly = makeClip("c2", ["web-speech"]);
    const todo = makeClip("c3", ["whisper-tiny.en"]);
    const result = unprocessedRuns([done, liveOnly, todo], {}, [makeEntry("c1", "whisper-tiny.en")]);
    expect(result).toEqual([{ clip: todo, models: ["whisper-tiny.en"] }]);
  });
});
