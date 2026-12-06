import { describe, expect, it } from "vitest";
import { startResourceProbe, type ProbeEnv } from "../../src/metrics/resource-probe";

/** A manual clock with timers and animation frames the test advances itself. */
function fakeEnv(extra: Partial<ProbeEnv> = {}) {
  let t = 0;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; every: number; due: number }>();
  const frames = new Map<number, (ts: number) => void>();
  let hidden = false;
  const env: ProbeEnv = {
    now: () => t,
    setInterval: (fn, every) => {
      const id = nextId++;
      timers.set(id, { fn, every, due: t + every });
      return id;
    },
    clearInterval: (id) => void timers.delete(id as number),
    requestAnimationFrame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => void frames.delete(id as number),
    isHidden: () => hidden,
    ...extra,
  };
  return {
    env,
    setHidden: (v: boolean) => void (hidden = v),
    /** Moves the clock to `to`, firing each timer once if it is due (a late tick, as under load). */
    tickAt(to: number) {
      t = to;
      for (const timer of timers.values()) {
        timer.fn();
        timer.due = t + timer.every;
      }
    },
    frameAt(to: number) {
      t = to;
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, cb] of pending) cb(to);
    },
  };
}

describe("startResourceProbe", () => {
  it("reports the worst event-loop delay beyond the timer interval", async () => {
    const f = fakeEnv();
    const probe = startResourceProbe(f.env);
    f.tickAt(50);
    f.tickAt(100);
    f.tickAt(400); // 300 ms elapsed for a 50 ms timer: 250 ms late
    f.tickAt(450);
    expect((await probe.stop()).maxDriftMs).toBe(250);
  });

  it("totals long tasks reported by the observer", async () => {
    let report: (ms: number) => void = () => {};
    const f = fakeEnv({ observeLongTasks: (cb) => ((report = cb), () => {}) });
    const probe = startResourceProbe(f.env);
    report(80);
    report(120);
    report(60);
    const r = await probe.stop();
    expect([r.longTaskCount, r.longTaskTotalMs, r.longTaskMaxMs]).toEqual([3, 260, 120]);
  });

  it("counts slow animation frames and the worst frame gap", async () => {
    const f = fakeEnv();
    const probe = startResourceProbe(f.env);
    f.frameAt(16);
    f.frameAt(32);
    f.frameAt(152); // a 120 ms gap
    f.frameAt(168);
    const r = await probe.stop();
    expect([r.slowFrames, r.worstFrameMs]).toEqual([1, 120]);
  });

  it("keeps the start, peak and end of the JS heap", async () => {
    const heap = [100, 180, 140];
    let i = 0;
    const f = fakeEnv({ heapMb: () => heap[Math.min(i++, heap.length - 1)] ?? null });
    const probe = startResourceProbe(f.env);
    f.tickAt(50);
    const r = await probe.stop();
    expect([r.heapStartMb, r.heapPeakMb, r.heapEndMb]).toEqual([100, 180, 140]);
  });

  it("keeps the highest CPU pressure level seen", async () => {
    let report: (s: string) => void = () => {};
    const f = fakeEnv({ observePressure: async (cb) => ((report = cb), () => {}) });
    const probe = startResourceProbe(f.env);
    await Promise.resolve();
    report("fair");
    report("critical");
    report("nominal");
    expect((await probe.stop()).cpuPressurePeak).toBe("critical");
  });

  it("reads the user-agent memory before and after, and gives up on a slow reading", async () => {
    const reads = [500, 650];
    const f = fakeEnv({ uaMemoryMb: async () => reads.shift() ?? null });
    const probe = startResourceProbe(f.env);
    const r = await probe.stop();
    expect([r.uaMemoryStartMb, r.uaMemoryEndMb]).toEqual([500, 650]);

    const slow = fakeEnv({ uaMemoryMb: () => new Promise(() => {}), uaMemoryTimeoutMs: 5 });
    const r2 = await startResourceProbe(slow.env).stop();
    expect([r2.uaMemoryStartMb, r2.uaMemoryEndMb]).toEqual([null, null]);
  });

  it("leaves measures it cannot take as null", async () => {
    const f = fakeEnv();
    const probe = startResourceProbe(f.env);
    const r = await probe.stop();
    expect(r.heapPeakMb).toBeNull();
    expect(r.longTaskCount).toBeNull();
    expect(r.cpuPressurePeak).toBeNull();
    expect(r.uaMemoryStartMb).toBeNull();
  });

  it("ignores delay and frames while the tab is hidden and reports how long it was hidden", async () => {
    const f = fakeEnv();
    const probe = startResourceProbe(f.env);
    f.tickAt(50);
    f.setHidden(true);
    f.tickAt(1050); // throttled timer in a background tab
    f.frameAt(2000);
    f.setHidden(false);
    f.tickAt(1100);
    const r = await probe.stop();
    expect(r.maxDriftMs).toBe(0);
    expect(r.hiddenMs).toBeGreaterThanOrEqual(1000);
  });
});
