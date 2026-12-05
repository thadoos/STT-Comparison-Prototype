import { describe, expect, it } from "vitest";
import { createFrameBatcher } from "../../src/ui/frame-batch";

function setup() {
  const frames: (() => void)[] = [];
  const applied: [string, number][][] = [];
  const b = createFrameBatcher<number>((m) => applied.push([...m]), (cb) => frames.push(cb));
  return { b, frames, applied };
}

describe("createFrameBatcher", () => {
  it("applies once per frame with the latest value per key", () => {
    const { b, frames, applied } = setup();
    b.push("a", 1);
    b.push("a", 2);
    b.push("b", 3);
    expect(frames).toHaveLength(1);
    expect(applied).toEqual([]);
    frames.shift()?.();
    expect(applied).toEqual([[["a", 2], ["b", 3]]]);
    b.push("a", 4);
    expect(frames).toHaveLength(1);
  });

  it("drop removes a queued value and flush applies at once", () => {
    const { b, frames, applied } = setup();
    b.push("a", 1);
    b.push("b", 2);
    b.drop("a");
    b.flush();
    expect(applied).toEqual([[["b", 2]]]);
    frames.shift()?.();
    expect(applied).toHaveLength(1);
  });
});
