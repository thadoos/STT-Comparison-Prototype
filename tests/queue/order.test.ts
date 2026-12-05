import { describe, expect, it } from "vitest";
import { planBatch, shuffle, type PendingRun } from "../../src/queue/order";

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("shuffle", () => {
  it("shuffle is deterministic for a seeded rand and does not mutate", () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8];
    const copy = [...xs];
    const a = shuffle(xs, seeded(42));
    const b = shuffle(xs, seeded(42));
    expect(a).toEqual(b);
    expect(xs).toEqual(copy);
    expect([...a].sort((p, q) => p - q)).toEqual(copy);
    expect(a).not.toBe(xs);
  });
});

describe("planBatch", () => {
  const pending: PendingRun[] = [
    { clipId: "c3", clipIndex: 3, model: "whisper-base.en" },
    { clipId: "c1", clipIndex: 1, model: "whisper-tiny.en" },
    { clipId: "c2", clipIndex: 2, model: "whisper-base.en" },
    { clipId: "c3", clipIndex: 3, model: "whisper-tiny.en" },
    { clipId: "c1", clipIndex: 1, model: "whisper-base.en" },
  ];

  it("planBatch groups by model and sorts clips by index", () => {
    const plan = planBatch(pending, null, seeded(1));
    expect(plan).toHaveLength(2);
    const byModel = Object.fromEntries(plan.map((p) => [p.model, p.clipIds]));
    expect(byModel["whisper-tiny.en"]).toEqual(["c1", "c3"]);
    expect(byModel["whisper-base.en"]).toEqual(["c1", "c2", "c3"]);
  });

  it("planBatch puts the loaded model first", () => {
    for (let seed = 0; seed < 20; seed++) {
      expect(planBatch(pending, "whisper-base.en", seeded(seed))[0]?.model).toBe("whisper-base.en");
      expect(planBatch(pending, "whisper-tiny.en", seeded(seed))[0]?.model).toBe("whisper-tiny.en");
    }
  });

  it("planBatch ignores a loaded model that is not in the batch", () => {
    const plan = planBatch(pending, "whisper-small.en", seeded(3));
    expect(plan.map((p) => p.model).sort()).toEqual(["whisper-base.en", "whisper-tiny.en"]);
  });

  it("planBatch shuffles model order across seeds", () => {
    const many: PendingRun[] = (["whisper-tiny.en", "whisper-base.en", "whisper-small.en", "whisper-medium.en"] as const).map(
      (model) => ({ clipId: "c1", clipIndex: 1, model }),
    );
    const orders = new Set<string>();
    for (let seed = 0; seed < 30; seed++) orders.add(planBatch(many, null, seeded(seed)).map((p) => p.model).join(","));
    expect(orders.size).toBeGreaterThan(1);
  });
});
