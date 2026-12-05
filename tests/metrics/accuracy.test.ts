import { describe, expect, it } from "vitest";
import { computeAccuracy, isSuspectEmpty, median } from "../../src/metrics/accuracy";

describe("computeAccuracy", () => {
  it("matches after normalisation", () => {
    const a = computeAccuracy("turn on light 3", "Turn on light three.");
    expect(a.wer).toBe(0);
    expect(a.exactMatch).toBe(true);
    expect(a.cer).toBe(0);
  });
  it("counts subs, dels, ins", () => {
    const a = computeAccuracy("a b c d", "a x c");
    expect(a).toMatchObject({ subs: 1, dels: 1, ins: 0, wer: 0.5, exactMatch: false });
  });
  it("counts insertions", () => {
    const a = computeAccuracy("a b", "a b c");
    expect(a.ins).toBe(1);
    expect(a.wer).toBe(0.5);
  });
  it("computes cer without spaces", () => {
    expect(computeAccuracy("cat", "cut").cer).toBeCloseTo(1 / 3);
  });
  it("returns nulls for empty reference", () => {
    const nulls = { wer: null, subs: null, dels: null, ins: null, cer: null, exactMatch: null };
    expect(computeAccuracy("", "anything")).toEqual(nulls);
    expect(computeAccuracy("   ", "x")).toEqual(nulls);
    expect(computeAccuracy("!!!", "x")).toEqual(nulls);
  });
  it("handles empty hypothesis", () => {
    expect(computeAccuracy("a b", "")).toMatchObject({ dels: 2, wer: 1, exactMatch: false });
  });
});

describe("isSuspectEmpty", () => {
  it("flags near-empty text", () => {
    expect(isSuspectEmpty(" . ")).toBe(true);
    expect(isSuspectEmpty("a")).toBe(true);
    expect(isSuspectEmpty("ok")).toBe(false);
  });
});

describe("median", () => {
  it("works", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
