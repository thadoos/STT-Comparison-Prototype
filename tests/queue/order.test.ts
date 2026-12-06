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
    { clipId: "c3", clipIndex: 3, variant: "whisper-base.en@wasm" },
    { clipId: "c1", clipIndex: 1, variant: "whisper-tiny.en@wasm" },
    { clipId: "c2", clipIndex: 2, variant: "whisper-base.en@wasm" },
    { clipId: "c3", clipIndex: 3, variant: "whisper-tiny.en@wasm" },
    { clipId: "c1", clipIndex: 1, variant: "whisper-base.en@wasm" },
  ];

  it("planBatch groups by variant and sorts clips by index", () => {
    const plan = planBatch(pending, null, seeded(1));
    expect(plan).toHaveLength(2);
    const byVariant = Object.fromEntries(plan.map((p) => [p.variant, p.clipIds]));
    expect(byVariant["whisper-tiny.en@wasm"]).toEqual(["c1", "c3"]);
    expect(byVariant["whisper-base.en@wasm"]).toEqual(["c1", "c2", "c3"]);
  });

  it("planBatch puts the loaded model first", () => {
    for (let seed = 0; seed < 20; seed++) {
      expect(planBatch(pending, "whisper-base.en@wasm", seeded(seed))[0]?.variant).toBe("whisper-base.en@wasm");
      expect(planBatch(pending, "whisper-tiny.en@wasm", seeded(seed))[0]?.variant).toBe("whisper-tiny.en@wasm");
    }
  });

  it("planBatch ignores a loaded model that is not in the batch", () => {
    const plan = planBatch(pending, "whisper-small.en@wasm", seeded(3));
    expect(plan.map((p) => p.variant).sort()).toEqual(["whisper-base.en@wasm", "whisper-tiny.en@wasm"]);
  });

  it("planBatch keeps the same model on two backends as two variants; only the loaded variant goes first", () => {
    const both: PendingRun[] = [
      { clipId: "c1", clipIndex: 1, variant: "whisper-tiny.en@webgpu" },
      { clipId: "c1", clipIndex: 1, variant: "whisper-tiny.en@wasm" },
      { clipId: "c2", clipIndex: 2, variant: "whisper-tiny.en@wasm" },
    ];
    for (let seed = 0; seed < 20; seed++) {
      const plan = planBatch(both, "whisper-tiny.en@wasm", seeded(seed));
      expect(plan).toHaveLength(2);
      expect(plan[0]).toEqual({ variant: "whisper-tiny.en@wasm", clipIds: ["c1", "c2"] });
      expect(planBatch(both, "whisper-tiny.en@webgpu", seeded(seed))[0]?.variant).toBe("whisper-tiny.en@webgpu");
    }
  });

  it("planBatch shuffles model order across seeds", () => {
    const many: PendingRun[] = (["whisper-tiny.en@wasm", "whisper-base.en@webgpu", "whisper-small.en@wasm", "whisper-medium.en@wasm"] as const).map(
      (variant) => ({ clipId: "c1", clipIndex: 1, variant }),
    );
    const orders = new Set<string>();
    for (let seed = 0; seed < 30; seed++) orders.add(planBatch(many, null, seeded(seed)).map((p) => p.variant).join(","));
    expect(orders.size).toBeGreaterThan(1);
  });
});
