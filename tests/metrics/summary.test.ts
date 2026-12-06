import { describe, expect, it } from "vitest";
import { summarise } from "../../src/metrics/summary";
import type { LogEntry } from "../../src/log/schema";
import { CLIP_TOO_LONG, DOWNLOAD_DECLINED, NOT_DOWNLOADED } from "../../src/log/schema";
import type { Condition, ModelId } from "../../src/types";

function entry(o: {
  model?: ModelId; backend?: LogEntry["backend"]; wer?: number | null; werPunct?: number | null; old?: boolean; proc?: number | null; rtf?: number | null; first?: number | null;
  error?: boolean | NonNullable<LogEntry["error"]>; warmup?: boolean; conc?: boolean; condition?: Condition;
}): LogEntry {
  return {
    model: o.model ?? "whisper-tiny.en",
    backend: o.backend ?? (o.model === "web-speech" ? "n/a" : "wasm"),
    tags: { condition: o.condition ?? "normal", type: "command", note: "" },
    run: { warmup: o.warmup ?? false, concurrentRecording: o.conc ?? false },
    referenceText: "What time is it?",
    finalText: "what time is it",
    accuracy: o.old ? { wer: o.wer ?? null } : { wer: o.wer ?? null, werPunct: o.werPunct ?? null },
    timings: { processingMs: o.proc ?? null, rtf: o.rtf ?? null, firstTextMs: o.first ?? null },
    error: o.error === true ? { kind: "other", message: "x" } : o.error || null,
  } as unknown as LogEntry;
}

describe("summarise", () => {
  it("excludes warmup and concurrent, computes failureRate", () => {
    const s = summarise([
      entry({ wer: 0, proc: 100, rtf: 1, first: 10 }),
      entry({ wer: 0.5, proc: 300, rtf: 3, first: 30 }),
      entry({ error: true }),
      entry({ warmup: true, wer: 1, proc: 9999 }),
      entry({ conc: true, wer: 1, proc: 9999 }),
    ], "wasm");
    expect(s).toHaveLength(1);
    expect(s[0]).toEqual({
      variant: "whisper-tiny.en@wasm", model: "whisper-tiny.en", backend: "wasm", runs: 3, medianWer: 0.25, medianWerPunct: null, meanWer: 0.25, meanWerPunct: null, medianProcessingMs: 200,
      medianRtf: 2, medianFirstTextMs: 20, failureRate: 1 / 3,
    });
  });
  it("orders by display order and null rtf for web-speech", () => {
    const s = summarise([
      entry({ model: "web-speech", wer: 0.1, first: 5 }),
      entry({ model: "whisper-base.en", wer: 0.2, rtf: 1 }),
    ], "wasm");
    expect(s.map((m) => m.variant)).toEqual(["whisper-base.en@wasm", "web-speech"]);
    expect(s[1]?.medianRtf).toBeNull();
    expect(s[1]?.backend).toBeNull();
  });
  it("groups by model and backend", () => {
    const s = summarise([
      entry({ backend: "wasm", proc: 300 }),
      entry({ backend: "webgpu", proc: 100 }),
      entry({ backend: "webgpu", proc: 200 }),
      entry({ backend: "n/a", error: true }),
    ], "webgpu");
    expect(s.map((m) => [m.variant, m.runs, m.medianProcessingMs])).toEqual([
      ["whisper-tiny.en@webgpu", 3, 150],
      ["whisper-tiny.en@wasm", 1, 300],
    ]);
  });
  it("excludes declined downloads from runs and failure rate", () => {
    const s = summarise([
      entry({ wer: 0, proc: 100 }),
      entry({ error: { kind: "other", message: DOWNLOAD_DECLINED } }),
      entry({ model: "whisper-base.en", error: { kind: "other", message: DOWNLOAD_DECLINED } }),
      entry({ model: "whisper-small.en", error: { kind: "other", message: NOT_DOWNLOADED } }),
    ], "wasm");
    expect(s).toHaveLength(1);
    expect(s[0]?.runs).toBe(1);
    expect(s[0]?.failureRate).toBe(0);
  });
  it("excludes clips over a model's length limit from runs and failure rate", () => {
    const s = summarise([
      entry({ model: "moonshine-tiny", wer: 0.1, proc: 100 }),
      entry({ model: "moonshine-tiny", error: { kind: "other", message: `${CLIP_TOO_LONG}: longer than the Moonshine limit of 30 s` } }),
    ], "wasm");
    expect(s).toHaveLength(1);
    expect(s[0]?.runs).toBe(1);
    expect(s[0]?.failureRate).toBe(0);
  });
  it("summarises werPunct beside WER", () => {
    const s = summarise([
      entry({ wer: 0, werPunct: 0.2 }),
      entry({ wer: 0.5, werPunct: 0.6 }),
      entry({ wer: 0.1, werPunct: null }),
    ], "wasm");
    expect(s[0]?.medianWer).toBe(0.1);
    expect(s[0]?.medianWerPunct).toBeCloseTo(0.4);
    expect(s[0]?.meanWerPunct).toBeCloseTo(0.4);
    expect(s[0]?.meanWer).toBeCloseTo(0.2);
  });
  it("computes werPunct on the fly for old entries lacking it", () => {
    const s = summarise([entry({ wer: 0, old: true })], "wasm");
    expect(s[0]?.medianWerPunct).toBeCloseTo(0.2);
  });
  it("filters by condition", () => {
    const s = summarise([entry({ condition: "noisy", wer: 1 }), entry({ wer: 0 })], "wasm", "normal");
    expect(s[0]?.runs).toBe(1);
    expect(s[0]?.medianWer).toBe(0);
  });
});
