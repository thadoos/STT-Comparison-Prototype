import { describe, expect, it } from "vitest";
import { LinearResampler } from "../../src/live/resampler";

function ramp(n: number): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => i);
}

describe("LinearResampler", () => {
  it("passes equal rates through", () => {
    const r = new LinearResampler(16000, 16000);
    expect([...r.process(new Float32Array([1, 2, 3]))]).toEqual([1, 2, 3]);
  });

  it("downsamples 48 kHz to 16 kHz continuously across chunks", () => {
    const input = ramp(4800);
    const whole = new LinearResampler(48000, 16000).process(input);
    const r = new LinearResampler(48000, 16000);
    const parts: number[] = [];
    for (let i = 0; i < input.length; i += 127) parts.push(...r.process(input.subarray(i, i + 127)));
    expect(whole.length).toBe(1600);
    expect(parts).toHaveLength(1600);
    parts.forEach((v, i) => expect(v).toBeCloseTo(i * 3, 3));
  });

  it("interpolates 44.1 kHz between chunk boundaries", () => {
    const r = new LinearResampler(44100, 16000);
    const input = ramp(44100);
    const out: number[] = [];
    for (let i = 0; i < input.length; i += 128) out.push(...r.process(input.subarray(i, i + 128)));
    expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1);
    out.forEach((v, i) => expect(v).toBeCloseTo((i * 44100) / 16000, 2));
  });
});
