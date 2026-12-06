import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import type { ResourceUsage } from "../../src/metrics/resource-probe";
import { resourceLine, summariseResources } from "../../src/metrics/resource-summary";
import type { ModelId } from "../../src/types";

const usage = (o: Partial<ResourceUsage> = {}): ResourceUsage => ({
  heapStartMb: 10, heapPeakMb: 40, heapEndMb: 20, uaMemoryStartMb: null, uaMemoryEndMb: null,
  longTaskCount: 2, longTaskTotalMs: 100, longTaskMaxMs: 60, maxDriftMs: 80, slowFrames: 2,
  worstFrameMs: 90, cpuPressurePeak: "nominal", hiddenMs: 0, ...o,
});

function entry(o: {
  model?: ModelId;
  backend?: "wasm" | "webgpu";
  resources?: ResourceUsage;
  warmup?: boolean;
  conc?: boolean;
  error?: boolean;
}): LogEntry {
  return {
    clipId: "c1",
    model: o.model ?? "whisper-tiny.en",
    backend: o.backend ?? "wasm",
    engine: "local",
    run: { warmup: o.warmup ?? false, concurrentRecording: o.conc ?? false },
    error: o.error ? { kind: "other", message: "x" } : null,
    ...(o.resources ? { resources: o.resources } : {}),
  } as unknown as LogEntry;
}

describe("summariseResources", () => {
  it("averages memory and lag per variant and takes the worst freeze and highest pressure", () => {
    const rows = summariseResources(
      [
        entry({ resources: usage({ heapPeakMb: 40, heapStartMb: 10, heapEndMb: 20, maxDriftMs: 80, longTaskTotalMs: 100, slowFrames: 2, cpuPressurePeak: "fair" }) }),
        entry({ resources: usage({ heapPeakMb: 60, heapStartMb: 10, heapEndMb: 40, maxDriftMs: 200, longTaskTotalMs: 300, slowFrames: 4, cpuPressurePeak: "serious" }) }),
      ],
      "wasm",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      variant: "whisper-tiny.en@wasm",
      runs: 2,
      heapPeakMb: 50,
      heapGrowthMb: 20,
      worstFreezeMs: 200,
      meanLongTaskMs: 200,
      meanSlowFrames: 3,
      cpuPressurePeak: "serious",
    });
  });

  it("separates variants of the same model on different backends", () => {
    const rows = summariseResources(
      [entry({ backend: "wasm", resources: usage() }), entry({ backend: "webgpu", resources: usage() })],
      "wasm",
    );
    expect(rows.map((r) => r.variant).sort()).toEqual(["whisper-tiny.en@wasm", "whisper-tiny.en@webgpu"]);
  });

  it("skips warm-ups, runs during a recording, failed runs and entries without measurements", () => {
    const rows = summariseResources(
      [
        entry({ warmup: true, resources: usage() }),
        entry({ conc: true, resources: usage() }),
        entry({ error: true, resources: usage() }),
        entry({}),
      ],
      "wasm",
    );
    expect(rows).toEqual([]);
  });

  it("leaves lag out of the averages for runs where the tab was hidden but keeps their memory", () => {
    const rows = summariseResources(
      [
        entry({ resources: usage({ maxDriftMs: 50, heapPeakMb: 40 }) }),
        entry({ resources: usage({ maxDriftMs: 5000, heapPeakMb: 80, hiddenMs: 3000 }) }),
      ],
      "wasm",
    );
    expect(rows[0]).toMatchObject({ runs: 2, lagRuns: 1, worstFreezeMs: 50, heapPeakMb: 60 });
  });

  it("returns null for a measure no run could take", () => {
    const rows = summariseResources(
      [entry({ resources: usage({ heapPeakMb: null, heapStartMb: null, heapEndMb: null, longTaskTotalMs: null, cpuPressurePeak: null }) })],
      "wasm",
    );
    expect(rows[0]).toMatchObject({ heapPeakMb: null, heapGrowthMb: null, meanLongTaskMs: null, cpuPressurePeak: null });
  });

  it("limits the rows to the chosen variants when a filter is set", () => {
    const rows = summariseResources(
      [entry({ model: "whisper-tiny.en", resources: usage() }), entry({ model: "whisper-base.en", resources: usage() })],
      "wasm",
      ["whisper-base.en@wasm"],
    );
    expect(rows.map((r) => r.variant)).toEqual(["whisper-base.en@wasm"]);
  });
});

describe("resourceLine", () => {
  it("summarises memory, freeze, long tasks, slow frames and pressure in one line", () => {
    expect(resourceLine(usage({ cpuPressurePeak: "fair" }))).toBe(
      "Heap 10 to 20 MB (peak 40) · worst freeze 80 ms · 2 long tasks, 100 ms · 2 slow frames · CPU pressure fair",
    );
  });

  it("leaves out what was not measured and flags a hidden tab", () => {
    const line = resourceLine(
      usage({ heapStartMb: null, heapPeakMb: null, heapEndMb: null, longTaskCount: 0, longTaskTotalMs: 0, slowFrames: 0, cpuPressurePeak: null, hiddenMs: 2500 }),
    );
    expect(line).toBe("Worst freeze 80 ms · no long tasks · tab hidden 2.5 s, lag unreliable");
  });

  it("includes page and worker memory when it was measured", () => {
    expect(resourceLine(usage({ uaMemoryStartMb: 500, uaMemoryEndMb: 650, longTaskCount: null, maxDriftMs: null, slowFrames: null }))).toContain(
      "Page and workers 500 to 650 MB",
    );
  });
});
