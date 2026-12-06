import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import { buildMatrix, formatMetric, metricTone } from "../../src/metrics/matrix";
import { DOWNLOAD_DECLINED, NOT_DOWNLOADED } from "../../src/log/schema";
import type { Clip, ModelId, VariantKey } from "../../src/types";

const T = "whisper-tiny.en@wasm";

function clip(id: string, index: number, models: VariantKey[] = []): Clip {
  return { id, index, models } as unknown as Clip;
}

function entry(o: {
  clip: string; model?: ModelId; backend?: LogEntry["backend"]; wer?: number | null; werPunct?: number | null; old?: boolean; ref?: string; text?: string; first?: number | null; proc?: number | null;
  rtf?: number | null; warmup?: boolean; error?: NonNullable<LogEntry["error"]>; empty?: boolean;
}): LogEntry {
  return {
    clipId: o.clip,
    model: o.model ?? "whisper-tiny.en",
    backend: o.backend ?? (o.model === "web-speech" ? "n/a" : "wasm"),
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
      "wasm",
    );
    expect(m.rows[0]?.cells[T]?.value).toBe(0.2);
    expect(m.totals[T]?.runs).toBe(1);
  });

  it("ignores warm-up entries entirely", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", wer: 0.1, warmup: true })]), "wer", "wasm");
    expect(m.variants).toEqual([]);
    expect(m.rows[0]?.cells).toEqual({});
  });

  it("gives null WER without a reference", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", wer: null, proc: 100 })]), "wer", "wasm");
    const cell = m.rows[0]?.cells[T];
    expect(cell?.value).toBeNull();
    expect(cell?.error).toBe(false);
    expect(m.totals[T]?.mean).toBeNull();
  });

  it("reads the right field per metric", () => {
    const es = wrap([entry({ clip: "a", wer: 0.1, werPunct: 0.15, first: 11, proc: 22, rtf: 0.3 })]);
    const v = (metric: "wer" | "werPunct" | "firstText" | "finalLatency" | "rtf") =>
      buildMatrix([clip("a", 1)], es, metric, "wasm").rows[0]?.cells[T]?.value;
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
      "wasm",
    );
    expect(m.rows[1]?.cells[T]?.value).toBeCloseTo(0.2);
    expect(m.rows[0]?.cells[T]?.value).toBeNull();
    expect(m.totals[T]?.mean).toBeCloseTo(0.2);
  });

  it("keeps a stored werPunct of null (no reference) instead of recomputing", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", werPunct: null, ref: "x y", text: "x" })]), "werPunct", "wasm");
    expect(m.rows[0]?.cells[T]?.value).toBeNull();
  });

  it("counts errors but does not average them", () => {
    const m = buildMatrix(
      [clip("a", 1), clip("b", 2)],
      wrap([
        entry({ clip: "a", wer: 0.2 }),
        entry({ clip: "b", wer: 0.9, error: { kind: "crash", message: "x" } }),
      ]),
      "wer",
      "wasm",
    );
    const t = m.totals[T];
    expect(t).toEqual({ runs: 2, errors: 1, mean: 0.2, median: 0.2, worst: 0.2 });
    const errCell = m.rows[0]?.cells[T];
    expect(errCell?.error).toBe(true);
    expect(errCell?.value).toBeNull();
  });

  it("excludes declined downloads", () => {
    const m = buildMatrix(
      [clip("a", 1)],
      wrap([entry({ clip: "a", error: { kind: "other", message: DOWNLOAD_DECLINED } })]),
      "wer",
      "wasm",
    );
    expect(m.variants).toEqual([]);
    expect(m.rows[0]?.cells[T]?.error).toBe(false);
  });

  it("computes mean, median and worst", () => {
    const m = buildMatrix(
      [clip("a", 1), clip("b", 2), clip("c", 3)],
      wrap([entry({ clip: "a", proc: 100 }), entry({ clip: "b", proc: 200 }), entry({ clip: "c", proc: 600 })]),
      "finalLatency",
      "wasm",
    );
    expect(m.totals[T]).toEqual({ runs: 3, errors: 0, mean: 300, median: 200, worst: 600 });
  });

  it("orders rows newest first and models in catalogue order", () => {
    const m = buildMatrix(
      [clip("a", 1, ["web-speech"]), clip("b", 2)],
      wrap([entry({ clip: "a", model: "whisper-base.en" }), entry({ clip: "b", model: "whisper-tiny.en" })]),
      "wer",
      "wasm",
    );
    expect(m.rows.map((r) => r.clip.id)).toEqual(["b", "a"]);
    expect(m.variants).toEqual(["whisper-tiny.en@wasm", "whisper-base.en@wasm", "web-speech"]);
  });

  it("makes the same model on WebGPU and on WASM two columns with their own totals", () => {
    const m = buildMatrix(
      [clip("a", 1, ["whisper-tiny.en@webgpu", "whisper-tiny.en@wasm"]), clip("b", 2)],
      wrap([
        entry({ clip: "a", backend: "wasm", proc: 300 }),
        entry({ clip: "a", backend: "webgpu", proc: 100 }),
        entry({ clip: "b", backend: "webgpu", proc: 200 }),
      ]),
      "finalLatency",
      "wasm",
    );
    expect(m.variants).toEqual(["whisper-tiny.en@webgpu", "whisper-tiny.en@wasm"]);
    expect(m.totals["whisper-tiny.en@webgpu"]).toEqual({ runs: 2, errors: 0, mean: 150, median: 150, worst: 200 });
    expect(m.totals["whisper-tiny.en@wasm"]?.runs).toBe(1);
    expect(m.rows[1]?.cells["whisper-tiny.en@wasm"]?.value).toBe(300);
  });

  it("assigns older entries without a backend to the legacy backend", () => {
    const m = buildMatrix(
      [clip("a", 1)],
      wrap([entry({ clip: "a", backend: "n/a", error: { kind: "oom", message: "x" } })]),
      "wer",
      "webgpu",
    );
    expect(m.variants).toEqual(["whisper-tiny.en@webgpu"]);
  });

  it("excludes runs skipped as not downloaded", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", error: { kind: "other", message: NOT_DOWNLOADED } })]), "wer", "wasm");
    expect(m.variants).toEqual([]);
    expect(m.totals).toEqual({});
  });

  it("flags empty output", () => {
    const m = buildMatrix([clip("a", 1)], wrap([entry({ clip: "a", empty: true })]), "wer", "wasm");
    expect(m.rows[0]?.cells[T]?.empty).toBe(true);
  });
});

describe("buildMatrix model filter", () => {
  const B = "whisper-base.en@wasm";
  const W = "web-speech";
  const clips = [clip("a", 1), clip("b", 2), clip("c", 3)];
  const es = wrap([
    entry({ clip: "a", wer: 0.1 }),
    entry({ clip: "a", model: "whisper-base.en", wer: 0.2 }),
    entry({ clip: "b", wer: 0.3 }),
    entry({ clip: "c", model: "whisper-base.en", wer: 0.4 }),
    entry({ clip: "c", wer: 0.5 }),
    entry({ clip: "c", model: "web-speech", wer: 0.6 }),
  ]);

  it("lists every variant in allVariants whatever the filter", () => {
    const m = buildMatrix(clips, es, "wer", "wasm", [T, B]);
    expect(m.allVariants).toEqual([T, B, W]);
    expect(m.variants).toEqual([T, B]);
  });

  it("keeps only the chosen columns and the clips that ran all of them", () => {
    const m = buildMatrix(clips, es, "wer", "wasm", [T, B]);
    expect(m.rows.map((r) => r.clip.id)).toEqual(["c", "a"]);
    expect(m.rows[0]?.cells[T]?.value).toBe(0.5);
    expect(m.rows[0]?.cells[B]?.value).toBe(0.4);
  });

  it("totals only count the shared clips", () => {
    const m = buildMatrix(clips, es, "wer", "wasm", [T, B]);
    expect(m.totals[T]?.runs).toBe(2);
    expect(m.totals[T]?.mean).toBeCloseTo(0.3);
    expect(m.totals[W]).toBeUndefined();
  });

  it("a single chosen model keeps every clip it ran", () => {
    const m = buildMatrix(clips, es, "wer", "wasm", [T]);
    expect(m.variants).toEqual([T]);
    expect(m.rows.map((r) => r.clip.id)).toEqual(["c", "b", "a"]);
  });

  it("does not count a skipped run as having the model", () => {
    const skipped = wrap([
      entry({ clip: "a", wer: 0.1 }),
      entry({ clip: "a", model: "whisper-base.en", error: { kind: "other", message: NOT_DOWNLOADED } }),
      entry({ clip: "b", wer: 0.1 }),
      entry({ clip: "b", model: "whisper-base.en", wer: 0.2 }),
    ]);
    const m = buildMatrix([clip("a", 1), clip("b", 2)], skipped, "wer", "wasm", [T, B]);
    expect(m.rows.map((r) => r.clip.id)).toEqual(["b"]);
  });

  it("ignores chosen variants that no clip has, and an empty choice means no filter", () => {
    expect(buildMatrix(clips, es, "wer", "wasm", ["whisper-small.en@wasm"]).rows).toHaveLength(3);
    expect(buildMatrix(clips, es, "wer", "wasm", []).variants).toEqual([T, B, W]);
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
