import { describe, expect, it } from "vitest";
import type { MatrixTotals } from "../../src/metrics/matrix";
import { backendLabels, bestModels, totalsText } from "../../src/ui/compare-logic";
import type { LogEntry } from "../../src/log/schema";

const t = (mean: number | null): MatrixTotals => ({ runs: 3, errors: 0, mean, median: mean, worst: mean });

describe("bestModels", () => {
  it("picks the lowest mean, keeping ties", () => {
    const totals = { "whisper-tiny.en@wasm": t(0.2), "whisper-base.en@webgpu": t(0.1), "whisper-small.en@wasm": t(0.1) };
    expect(bestModels(["whisper-tiny.en@wasm", "whisper-base.en@webgpu", "whisper-small.en@wasm"], totals)).toEqual([
      "whisper-base.en@webgpu",
      "whisper-small.en@wasm",
    ]);
  });

  it("ignores models without a mean and needs two to compare", () => {
    expect(bestModels(["whisper-tiny.en@wasm", "whisper-base.en@webgpu"], { "whisper-tiny.en@wasm": t(0.2), "whisper-base.en@webgpu": t(null) })).toEqual([]);
  });
});

describe("totalsText", () => {
  it("formats the totals line", () => {
    const r = totalsText("wer", { runs: 8, errors: 1, mean: 0.12, median: 0.09, worst: 0.31 });
    expect(r.stats).toContain("mean 12%");
    expect(r.runs).toBe("8 runs, 1 error");
  });
});

describe("backendLabels", () => {
  it("labels a Whisper variant with its backend and Web Speech with its processing", () => {
    const es = [
      { model: "web-speech", backend: "n/a", backendDetail: { processing: "cloud" } },
      { model: "whisper-tiny.en", backend: "wasm", backendDetail: { processing: null } },
    ] as unknown as LogEntry[];
    expect(backendLabels("whisper-tiny.en@webgpu", es)).toEqual(["WebGPU"]);
    expect(backendLabels("whisper-tiny.en@wasm", es)).toEqual(["WASM"]);
    expect(backendLabels("web-speech", es)).toEqual(["Cloud"]);
  });
});
