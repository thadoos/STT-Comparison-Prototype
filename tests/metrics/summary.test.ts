import { describe, expect, it } from "vitest";
import { summarise } from "../../src/metrics/summary";
import type { LogEntry } from "../../src/log/schema";
import { DOWNLOAD_DECLINED } from "../../src/queue/runner";
import type { Condition, ModelId } from "../../src/types";

function entry(o: {
  model?: ModelId; wer?: number | null; proc?: number | null; rtf?: number | null; first?: number | null;
  error?: boolean | NonNullable<LogEntry["error"]>; warmup?: boolean; conc?: boolean; condition?: Condition;
}): LogEntry {
  return {
    model: o.model ?? "whisper-tiny.en",
    tags: { condition: o.condition ?? "normal", type: "command", note: "" },
    run: { warmup: o.warmup ?? false, concurrentRecording: o.conc ?? false },
    accuracy: { wer: o.wer ?? null },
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
    ]);
    expect(s).toHaveLength(1);
    expect(s[0]).toEqual({
      model: "whisper-tiny.en", runs: 3, medianWer: 0.25, medianProcessingMs: 200,
      medianRtf: 2, medianFirstTextMs: 20, failureRate: 1 / 3,
    });
  });
  it("orders by first appearance and null rtf for web-speech", () => {
    const s = summarise([
      entry({ model: "web-speech", wer: 0.1, first: 5 }),
      entry({ model: "whisper-base.en", wer: 0.2, rtf: 1 }),
    ]);
    expect(s.map((m) => m.model)).toEqual(["web-speech", "whisper-base.en"]);
    expect(s[0]?.medianRtf).toBeNull();
  });
  it("excludes declined downloads from runs and failure rate", () => {
    const s = summarise([
      entry({ wer: 0, proc: 100 }),
      entry({ error: { kind: "other", message: DOWNLOAD_DECLINED } }),
      entry({ model: "whisper-base.en", error: { kind: "other", message: DOWNLOAD_DECLINED } }),
    ]);
    expect(s).toHaveLength(1);
    expect(s[0]?.runs).toBe(1);
    expect(s[0]?.failureRate).toBe(0);
  });
  it("filters by condition", () => {
    const s = summarise([entry({ condition: "noisy", wer: 1 }), entry({ wer: 0 })], "normal");
    expect(s[0]?.runs).toBe(1);
    expect(s[0]?.medianWer).toBe(0);
  });
});
