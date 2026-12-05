import { describe, expect, it } from "vitest";
import { InterimTracker } from "../../src/engines/web-speech/revisions";

function track(texts: string[]): InterimTracker {
  const t = new InterimTracker();
  for (const x of texts) t.push(x);
  return t;
}

describe("InterimTracker", () => {
  it("counts extensions without revisions", () => {
    const t = track(["turn", "turn on", "turn on the"]);
    expect(t.count).toBe(3);
    expect(t.revisions).toBe(0);
  });

  it("counts a changed earlier word as a revision", () => {
    const t = track(["turn of", "turn on"]);
    expect(t.count).toBe(2);
    expect(t.revisions).toBe(1);
  });

  it("ignores surrounding whitespace", () => {
    expect(track(["turn ", " turn on"]).revisions).toBe(0);
  });

  it("starts empty", () => {
    const t = new InterimTracker();
    expect([t.count, t.revisions]).toEqual([0, 0]);
  });
});
