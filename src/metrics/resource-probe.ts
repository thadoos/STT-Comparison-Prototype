/**
 * Measures what a run costs the page: memory, main-thread lag and CPU pressure. Everything is
 * passive (no interaction needed) and every measure the browser cannot give stays null.
 */

export type PressureLevel = "nominal" | "fair" | "serious" | "critical";

export interface ResourceUsage {
  /** JS heap of the page in MB (Chrome `performance.memory`): no WASM or GPU memory. */
  heapStartMb: number | null;
  heapPeakMb: number | null;
  heapEndMb: number | null;
  /** Page plus worker memory in MB (`measureUserAgentSpecificMemory`, Chrome with cross-origin isolation). */
  uaMemoryStartMb: number | null;
  uaMemoryEndMb: number | null;
  /** Main-thread tasks over 50 ms during the run. */
  longTaskCount: number | null;
  longTaskTotalMs: number | null;
  longTaskMaxMs: number | null;
  /** Worst lateness of a 50 ms timer: how long the page was unresponsive at its worst. */
  maxDriftMs: number | null;
  /** Animation frames that took over 50 ms, and the longest frame gap. */
  slowFrames: number | null;
  worstFrameMs: number | null;
  /** Highest CPU pressure level the browser reported. */
  cpuPressurePeak: PressureLevel | null;
  /** How long the tab was hidden: lag figures are not meaningful for that time. */
  hiddenMs: number;
}

export interface ProbeEnv {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  requestAnimationFrame(cb: (ts: number) => void): unknown;
  cancelAnimationFrame(handle: unknown): void;
  isHidden(): boolean;
  observeLongTasks?(cb: (durationMs: number) => void): (() => void) | null;
  heapMb?(): number | null;
  uaMemoryMb?(): Promise<number | null>;
  observePressure?(cb: (state: string) => void): Promise<(() => void) | null>;
  /** How long to wait for a user-agent memory reading before giving up. Default 5000. */
  uaMemoryTimeoutMs?: number;
}

export interface ResourceProbe {
  stop(): Promise<ResourceUsage>;
}

const TICK_MS = 50;
const SLOW_FRAME_MS = 50;
const PRESSURE_ORDER: readonly string[] = ["nominal", "fair", "serious", "critical"];

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function startResourceProbe(env: ProbeEnv): ResourceProbe {
  const timeoutMs = env.uaMemoryTimeoutMs ?? 5000;
  const readUaMemory = (): Promise<number | null> => {
    if (!env.uaMemoryMb) return Promise.resolve(null);
    const reading = env.uaMemoryMb().catch(() => null);
    const timeout = new Promise<null>((resolve) => globalThis.setTimeout(() => resolve(null), timeoutMs));
    return Promise.race([reading, timeout]);
  };
  const uaStart = readUaMemory();

  let heapStart: number | null = null;
  let heapPeak: number | null = null;
  const sampleHeap = (): number | null => {
    const v = env.heapMb?.() ?? null;
    if (v !== null) heapPeak = heapPeak === null ? v : Math.max(heapPeak, v);
    return v;
  };
  heapStart = sampleHeap();

  const long: number[] = [];
  const stopLong = env.observeLongTasks?.((ms) => long.push(ms)) ?? null;

  let pressurePeak = -1;
  let stopPressure: (() => void) | null = null;
  let stopped = false;
  void env.observePressure?.((state) => {
    pressurePeak = Math.max(pressurePeak, PRESSURE_ORDER.indexOf(state));
  }).then((stop) => {
    if (stopped) stop?.();
    else stopPressure = stop;
  });

  let maxDrift = 0;
  let hiddenMs = 0;
  let lastTick = env.now();
  let lastFrame: number | null = null;
  const timer = env.setInterval(() => {
    const now = env.now();
    const dt = now - lastTick;
    lastTick = now;
    if (env.isHidden()) {
      // A background tab's timers are throttled to about once a second: not lag.
      hiddenMs += dt;
      lastFrame = null;
      return;
    }
    maxDrift = Math.max(maxDrift, dt - TICK_MS);
    sampleHeap();
  }, TICK_MS);

  let slowFrames = 0;
  let worstFrame = 0;
  let frameHandle: unknown;
  const onFrame = (ts: number): void => {
    if (!env.isHidden()) {
      if (lastFrame !== null) {
        const gap = ts - lastFrame;
        worstFrame = Math.max(worstFrame, gap);
        if (gap > SLOW_FRAME_MS) slowFrames++;
      }
      lastFrame = ts;
    }
    frameHandle = env.requestAnimationFrame(onFrame);
  };
  frameHandle = env.requestAnimationFrame(onFrame);

  return {
    async stop() {
      stopped = true;
      env.clearInterval(timer);
      env.cancelAnimationFrame(frameHandle);
      stopLong?.();
      stopPressure?.();
      const heapEnd = sampleHeap();
      const uaEnd = await readUaMemory();
      const sawFrames = worstFrame > 0 || slowFrames > 0 || lastFrame !== null;
      return {
        heapStartMb: heapStart,
        heapPeakMb: heapPeak,
        heapEndMb: heapEnd,
        uaMemoryStartMb: await uaStart,
        uaMemoryEndMb: uaEnd,
        longTaskCount: env.observeLongTasks && stopLong ? long.length : null,
        longTaskTotalMs: env.observeLongTasks && stopLong ? round1(long.reduce((a, b) => a + b, 0)) : null,
        longTaskMaxMs: env.observeLongTasks && stopLong ? round1(Math.max(0, ...long)) : null,
        maxDriftMs: round1(maxDrift),
        slowFrames: sawFrames ? slowFrames : null,
        worstFrameMs: sawFrames ? round1(worstFrame) : null,
        cpuPressurePeak: pressurePeak >= 0 ? (PRESSURE_ORDER[pressurePeak] as PressureLevel) : null,
        hiddenMs: round1(hiddenMs),
      };
    },
  };
}

interface PressureObserverLike {
  observe(source: "cpu", options?: { sampleInterval?: number }): Promise<void>;
  disconnect(): void;
}
type PressureObserverCtor = new (cb: (records: { state: string }[]) => void) => PressureObserverLike;

/** The probe environment for a real page, using each API only where the browser has it. */
export function browserProbeEnv(): ProbeEnv {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize: number };
    measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
  };
  const toMb = (bytes: number): number => round1(bytes / (1024 * 1024));
  const env: ProbeEnv = {
    now: () => performance.now(),
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h) => globalThis.clearInterval(h as number),
    requestAnimationFrame: (cb) => requestAnimationFrame(cb),
    cancelAnimationFrame: (h) => cancelAnimationFrame(h as number),
    isHidden: () => document.visibilityState === "hidden",
  };
  if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
    env.observeLongTasks = (cb) => {
      const obs = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) cb(e.duration);
      });
      obs.observe({ entryTypes: ["longtask"] });
      return () => obs.disconnect();
    };
  }
  if (perf.memory) env.heapMb = () => (perf.memory ? toMb(perf.memory.usedJSHeapSize) : null);
  if (globalThis.crossOriginIsolated && typeof perf.measureUserAgentSpecificMemory === "function") {
    env.uaMemoryMb = async () => toMb((await perf.measureUserAgentSpecificMemory!()).bytes);
  }
  const Pressure = (globalThis as { PressureObserver?: PressureObserverCtor }).PressureObserver;
  if (Pressure) {
    env.observePressure = async (cb) => {
      try {
        const obs = new Pressure((records) => {
          for (const r of records) cb(r.state);
        });
        await obs.observe("cpu", { sampleInterval: 1000 });
        return () => obs.disconnect();
      } catch {
        return null;
      }
    };
  }
  return env;
}
