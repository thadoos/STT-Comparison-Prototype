import { describe, expect, it } from "vitest";
import type { MatrixTotals } from "../../src/metrics/matrix";
import { bestModels, totalsText } from "../../src/ui/compare-logic";

const t = (mean: number | null): MatrixTotals => ({ runs: 3, errors: 0, mean, median: mean, worst: mean });

describe("bestModels", () => {
  it("picks the lowest mean, keeping ties", () => {
    const totals = { "whisper-tiny.en": t(0.2), "whisper-base.en": t(0.1), "whisper-small.en": t(0.1) };
    expect(bestModels(["whisper-tiny.en", "whisper-base.en", "whisper-small.en"], totals)).toEqual([
      "whisper-base.en",
      "whisper-small.en",
    ]);
  });

  it("ignores models without a mean and needs two to compare", () => {
    expect(bestModels(["whisper-tiny.en", "whisper-base.en"], { "whisper-tiny.en": t(0.2), "whisper-base.en": t(null) })).toEqual([]);
  });
});

describe("totalsText", () => {
  it("formats the totals line", () => {
    const r = totalsText("wer", { runs: 8, errors: 1, mean: 0.12, median: 0.09, worst: 0.31 });
    expect(r.stats).toContain("mean 12%");
    expect(r.runs).toBe("8 runs, 1 error");
  });
});
