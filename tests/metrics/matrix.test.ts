import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import { buildMatrix, formatMetric, metricTone } from "../../src/metrics/matrix";
import { DOWNLOAD_DECLINED } from "../../src/log/schema";
import type { Clip, ModelId } from "../../src/types";

function clip(id: string, index: number, models: ModelId[] = []): Clip {
  return { id, index, models } as unknown as Clip;
}

function entry(o: {
  clip: string; model?: ModelId; wer?: number | null; werPunct?: number | null; old?: boolean; ref?: string; text?: string; first?: number | null; proc?: number | null;
  rtf?: number | null; warmup?: boolean; error?: NonNullable<LogEntry["error"]>; empty?: boolean;
}): LogEntry {
  return {
    clipId: o.clip,
    model: o.model ?? "whisper-tiny.en",
    run: { warmup: o.warmup ?? false },
    referenceText: o.ref ?? "",
    finalText: o.text ?? "",
    accuracy: o.old ? { wer: o.wer ?? null } : { wer: o.wer ?? null, werPunct: o.werPunct ?? null },
    timings: { firstTextMs: o.first ?? null, processingMs: o.proc ?? null, rtf: o.rtf ?? null },
    output: { suspectEmpty: o.empty ?? false },
    error: o.error ?? null,
  } as unknown as LogEntry;
}

const wrap = (es: LogEntry[]) => es.map((entry, key) => ({ key, entry }));

describe("buildMatrix", () => {
  it("uses the latest non-warmup entry per clip and model", () => {
    const m = buildMatrix(
      [clip("a", 1)],
      wrap([
        entry({ clip: "a", wer: 0.5 }),
        entry({ clip: "a", wer: 0.2 }),
        entry({ clip: "a", wer: 0.9, warmup: true }),
      ]),
      "wer",
    );
    expect(m.rows[0]?.cells["whisper-tiny.en"]?.value).toBe(0.2);
    expect(m.totals["whisper-tiny.en"]?.runs).toBe(1);
  });

  it("ignores warm-up entries entirely", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", wer: 0.1, warmup: true })]), "wer");
    expect(m.models).toEqual([]);
    expect(m.rows[0]?.cells).toEqual({});
  });

  it("gives null WER without a reference", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", wer: null, proc: 100 })]), "wer");
    const cell = m.rows[0]?.cells["whisper-tiny.en"];
    expect(cell?.value).toBeNull();
    expect(cell?.error).toBe(false);
    expect(m.totals["whisper-tiny.en"]?.mean).toBeNull();
  });

  it("reads the right field per metric", () => {
    const es = wrap([entry({ clip: "a", wer: 0.1, werPunct: 0.15, first: 11, proc: 22, rtf: 0.3 })]);
    const v = (metric: "wer" | "werPunct" | "firstText" | "finalLatency" | "rtf") =>
      buildMatrix([clip("a", 1)], es, metric).rows[0]?.cells["whisper-tiny.en"]?.value;
    expect(v("wer")).toBe(0.1);
    expect(v("werPunct")).toBe(0.15);
    expect(v("firstText")).toBe(11);
    expect(v("finalLatency")).toBe(22);
    expect(v("rtf")).toBe(0.3);
  });

  it("computes werPunct from reference and final text for old entries lacking it", () => {
    const m = buildMatrix(
      [clip("a", 1), clip("b", 2)],
      wrap([
        entry({ clip: "a", old: true, wer: 0, ref: "What time is it?", text: "what time is it" }),
        entry({ clip: "b", old: true, ref: "", text: "hi" }),
      ]),
      "werPunct",
    );
    expect(m.rows[1]?.cells["whisper-tiny.en"]?.value).toBeCloseTo(0.2);
    expect(m.rows[0]?.cells["whisper-tiny.en"]?.value).toBeNull();
    expect(m.totals["whisper-tiny.en"]?.mean).toBeCloseTo(0.2);
  });

  it("keeps a stored werPunct of null (no reference) instead of recomputing", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", werPunct: null, ref: "x y", text: "x" })]), "werPunct");
    expect(m.rows[0]?.cells["whisper-tiny.en"]?.value).toBeNull();
  });

  it("counts errors but does not average them", () => {
    const m = buildMatrix(
      [clip("a", 1), clip("b", 2)],
      wrap([
        entry({ clip: "a", wer: 0.2 }),
        entry({ clip: "b", wer: 0.9, error: { kind: "crash", message: "x" } }),
      ]),
      "wer",
    );
    const t = m.totals["whisper-tiny.en"];
    expect(t).toEqual({ runs: 2, errors: 1, mean: 0.2, median: 0.2, worst: 0.2 });
    const errCell = m.rows[0]?.cells["whisper-tiny.en"];
    expect(errCell?.error).toBe(true);
    expect(errCell?.value).toBeNull();
  });

  it("excludes declined downloads", () => {
    const m = buildMatrix(
      [clip("a", 1)],
      wrap([entry({ clip: "a", error: { kind: "other", message: DOWNLOAD_DECLINED } })]),
      "wer",
    );
    expect(m.models).toEqual([]);
    expect(m.rows[0]?.cells["whisper-tiny.en"]?.error).toBe(false);
  });

  it("computes mean, median and worst", () => {
    const m = buildMatrix(
      [clip("a", 1), clip("b", 2), clip("c", 3)],
      wrap([entry({ clip: "a", proc: 100 }), entry({ clip: "b", proc: 200 }), entry({ clip: "c", proc: 600 })]),
      "finalLatency",
    );
    expect(m.totals["whisper-tiny.en"]).toEqual({ runs: 3, errors: 0, mean: 300, median: 200, worst: 600 });
  });

  it("orders rows newest first and models in catalogue order", () => {
    const m = buildMatrix(
      [clip("a", 1, ["web-speech"]), clip("b", 2)],
      wrap([entry({ clip: "a", model: "whisper-base.en" }), entry({ clip: "b", model: "whisper-tiny.en" })]),
      "wer",
    );
    expect(m.rows.map((r) => r.clip.id)).toEqual(["b", "a"]);
    expect(m.models).toEqual(["whisper-tiny.en", "whisper-base.en", "web-speech"]);
  });

  it("flags empty output", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", empty: true })]), "wer");
    expect(m.rows[0]?.cells["whisper-tiny.en"]?.empty).toBe(true);
  });
});

describe("formatMetric", () => {
  it("formats WER", () => {
    expect(formatMetric("wer", 0)).toBe("0%");
    expect(formatMetric("wer", 0.045)).toBe("4.5%");
    expect(formatMetric("wer", 0.12)).toBe("12%");
    expect(formatMetric("wer", 0.05)).toBe("5%");
    expect(formatMetric("wer", 1.5)).toBe("150%");
  });
  it("formats werPunct as a percent like WER", () => {
    expect(formatMetric("werPunct", 0.2)).toBe("20%");
    expect(formatMetric("werPunct", 0.045)).toBe("4.5%");
    expect(formatMetric("werPunct", null)).toBe("-");
  });
  it("formats latencies", () => {
    expect(formatMetric("finalLatency", 840)).toBe("840 ms");
    expect(formatMetric("firstText", 999.4)).toBe("999 ms");
    expect(formatMetric("finalLatency", 1000)).toBe("1.00 s");
    expect(formatMetric("finalLatency", 1520)).toBe("1.52 s");
  });
  it("formats rtf and null", () => {
    expect(formatMetric("rtf", 0.42)).toBe("0.42x");
    expect(formatMetric("wer", null)).toBe("-");
    expect(formatMetric("rtf", null)).toBe("-");
  });
});

describe("metricTone", () => {
  it("grades werPunct like WER", () => {
    expect(metricTone("werPunct", 0.1)).toBe("good");
    expect(metricTone("werPunct", 0.25)).toBe("ok");
    expect(metricTone("werPunct", 0.26)).toBe("bad");
    expect(metricTone("werPunct", null)).toBe("none");
  });
  it("grades WER at the boundaries", () => {
    expect(metricTone("wer", 0)).toBe("good");
    expect(metricTone("wer", 0.1)).toBe("good");
    expect(metricTone("wer", 0.11)).toBe("ok");
    expect(metricTone("wer", 0.25)).toBe("ok");
    expect(metricTone("wer", 0.26)).toBe("bad");
    expect(metricTone("wer", null)).toBe("none");
  });
  it("has no tone for latency or rtf", () => {
    expect(metricTone("finalLatency", 5000)).toBe("none");
    expect(metricTone("firstText", 1)).toBe("none");
    expect(metricTone("rtf", 2)).toBe("none");
  });
});
