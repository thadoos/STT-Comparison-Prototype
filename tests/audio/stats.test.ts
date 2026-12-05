import { describe, it, expect } from "vitest";
import { computeStats } from "../../src/audio/stats";

function sine(n: number, rate: number, amp: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * 440 * i) / rate);
  return out;
}

describe("computeStats", () => {
  it("stats flags clipped at peak 0.99", () => {
    const pcm = new Float32Array([0, 0.99, -0.5]);
    expect(computeStats(pcm, 16000).clipped).toBe(true);
    expect(computeStats(new Float32Array([0, 0.98]), 16000).clipped).toBe(false);
  });

  it("stats flags tooQuiet for amplitude 0.001 sine", () => {
    const s = computeStats(sine(16000, 16000, 0.001), 16000);
    expect(s.tooQuiet).toBe(true);
    expect(computeStats(sine(16000, 16000, 0.5), 16000).tooQuiet).toBe(false);
  });

  it("stats of silence gives rmsDbfs -120 and tooQuiet true", () => {
    const s = computeStats(new Float32Array(1000), 16000);
    expect(s.rmsDbfs).toBe(-120);
    expect(s.tooQuiet).toBe(true);
    expect(s.peak).toBe(0);
  });

  it("durationMs = samples / rate * 1000", () => {
    expect(computeStats(new Float32Array(8000), 16000).durationMs).toBe(500);
    expect(computeStats(new Float32Array(24000), 48000).durationMs).toBe(500);
  });
});
