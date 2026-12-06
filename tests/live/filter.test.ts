import { describe, expect, it } from "vitest";
import { isHallucination, shouldDecode, toDbfs } from "../../src/live/filter";

const loud = { speechMs: 2000, rmsDbfs: -25 };
const short = { speechMs: 400, rmsDbfs: -25 };
const quiet = { speechMs: 2000, rmsDbfs: -50 };

describe("isHallucination", () => {
  it("drops empty and tag-only text always", () => {
    for (const t of ["", "   ", "[BLANK_AUDIO]", " (silence) ", "[Music]", "[BLANK_AUDIO] [BLANK_AUDIO]", "*sigh*", "..."]) {
      expect(isHallucination(t, loud), t).toBe(true);
    }
  });

  it("drops stock phrases only from short or quiet utterances", () => {
    for (const t of ["you", " You.", "Thank you.", "thank you!", "Thanks for watching!"]) {
      expect(isHallucination(t, short), t).toBe(true);
      expect(isHallucination(t, quiet), t).toBe(true);
      expect(isHallucination(t, loud), t).toBe(false);
    }
  });

  it("keeps real text", () => {
    expect(isHallucination("Turn on the lights.", short)).toBe(false);
    expect(isHallucination("Thank you very much", short)).toBe(false);
    expect(isHallucination("(laughs) that was fun", short)).toBe(false);
  });
});

describe("shouldDecode", () => {
  it("skips buffers without speech or near silence", () => {
    expect(shouldDecode({ speechMs: 0, rmsDbfs: -20 })).toBe(false);
    expect(shouldDecode({ speechMs: 300, rmsDbfs: -70 })).toBe(false);
    expect(shouldDecode({ speechMs: 300, rmsDbfs: -40 })).toBe(true);
  });

  it("converts RMS to dBFS", () => {
    expect(toDbfs(0)).toBe(-120);
    expect(toDbfs(1)).toBe(0);
    expect(toDbfs(0.1)).toBeCloseTo(-20);
  });
});
