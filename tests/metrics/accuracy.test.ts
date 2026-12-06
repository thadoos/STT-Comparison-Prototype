import { describe, expect, it } from "vitest";
import { computeAccuracy, isSuspectEmpty, median, werPunctOf, werWithPunctuation } from "../../src/metrics/accuracy";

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
    const nulls = { wer: null, werPunct: null, subs: null, dels: null, ins: null, cer: null, exactMatch: null };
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

describe("werPunct", () => {
  it("ignores a missing question mark in normal WER but counts it in werPunct", () => {
    const a = computeAccuracy("What time is it?", "what time is it");
    expect(a.wer).toBe(0);
    expect(a.werPunct).toBeCloseTo(1 / 5);
  });
  it("is 0 for identical punctuation, regardless of case", () =>
    expect(computeAccuracy("What time is it?", "WHAT time is it?").werPunct).toBe(0));
  it("counts wrong marks as substitutions", () =>
    expect(computeAccuracy("Stop. Go", "Stop, go").werPunct).toBeCloseTo(1 / 3));
  it("counts marks missing from the reference as insertions", () => {
    const a = computeAccuracy("hello there", "Hello, there.");
    expect(a.wer).toBe(0);
    expect(a.werPunct).toBe(1);
  });
  it("is null where wer is null, even for a reference of only marks", () => {
    expect(computeAccuracy("", "x.").werPunct).toBeNull();
    expect(computeAccuracy("?!", "x.").werPunct).toBeNull();
    expect(computeAccuracy("?!", "x.").wer).toBeNull();
  });
  it("is 1 for an empty hypothesis", () => expect(computeAccuracy("Hi there.", "").werPunct).toBe(1));
  it("werWithPunctuation computes it from entry-like objects", () => {
    expect(werWithPunctuation({ referenceText: "What time is it?", finalText: "what time is it" })).toBeCloseTo(1 / 5);
    expect(werWithPunctuation({ referenceText: "", finalText: "x" })).toBeNull();
  });
  it("werPunctOf falls back for old entries lacking the field", () => {
    const base = { referenceText: "What time is it?", finalText: "what time is it" };
    expect(werPunctOf({ ...base, accuracy: {} })).toBeCloseTo(1 / 5);
    expect(werPunctOf({ ...base, accuracy: { werPunct: 0.5 } })).toBe(0.5);
    expect(werPunctOf({ ...base, accuracy: { werPunct: null } })).toBeNull();
  });
});
