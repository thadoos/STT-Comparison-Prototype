import { describe, expect, it } from "vitest";
import { bulkRerunBlocked, pruneSelection, selectAllState, toggleAll } from "../../src/queue/selection";

describe("selectAllState", () => {
  it("is none for an empty selection, all when every clip is picked and some otherwise", () => {
    expect(selectAllState(new Set(), ["a", "b"])).toBe("none");
    expect(selectAllState(new Set(["a"]), ["a", "b"])).toBe("some");
    expect(selectAllState(new Set(["a", "b"]), ["a", "b"])).toBe("all");
  });

  it("is none when there are no clips", () => {
    expect(selectAllState(new Set(), [])).toBe("none");
  });
});

describe("toggleAll", () => {
  it("selects every clip unless all are already selected, then clears", () => {
    expect([...toggleAll(new Set(), ["a", "b"])].sort()).toEqual(["a", "b"]);
    expect([...toggleAll(new Set(["a"]), ["a", "b"])].sort()).toEqual(["a", "b"]);
    expect([...toggleAll(new Set(["a", "b"]), ["a", "b"])]).toEqual([]);
  });
});

describe("pruneSelection", () => {
  it("drops ids of clips that no longer exist", () => {
    expect([...pruneSelection(new Set(["a", "gone"]), ["a", "b"])]).toEqual(["a"]);
  });
});

describe("bulkRerunBlocked", () => {
  const idle = { recording: false, queueRunning: false, liveActive: false };
  it("is blocked while recording, processing or live", () => {
    expect(bulkRerunBlocked(idle)).toBe(false);
    expect(bulkRerunBlocked({ ...idle, recording: true })).toBe(true);
    expect(bulkRerunBlocked({ ...idle, queueRunning: true })).toBe(true);
    expect(bulkRerunBlocked({ ...idle, liveActive: true })).toBe(true);
  });
});
