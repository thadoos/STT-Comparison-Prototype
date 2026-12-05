import { describe, it, expect } from "vitest";
import { encodeWav, decodeWav } from "../../src/audio/wav";

function sine(n: number, rate: number, freq = 440, amp = 0.5): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

describe("wav", () => {
  it("wav round-trips a sine within 1/32768", async () => {
    const pcm = sine(1600, 16000);
    const buf = await encodeWav(pcm, 16000).arrayBuffer();
    const out = decodeWav(buf);
    expect(out.sampleRate).toBe(16000);
    expect(out.pcm.length).toBe(pcm.length);
    for (let i = 0; i < pcm.length; i++) {
      expect(Math.abs((out.pcm[i] ?? NaN) - (pcm[i] ?? NaN))).toBeLessThanOrEqual(1 / 32768);
    }
  });

  it("wav header has RIFF, WAVE, 16000 Hz, 16 bit, mono", async () => {
    const buf = await encodeWav(sine(100, 16000), 16000).arrayBuffer();
    const v = new DataView(buf);
    const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    expect(tag(0)).toBe("RIFF");
    expect(tag(8)).toBe("WAVE");
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(buf.byteLength).toBe(44 + 200);
  });

  it("encodeWav clamps values beyond ±1", async () => {
    const buf = await encodeWav(new Float32Array([2, -2]), 16000).arrayBuffer();
    const v = new DataView(buf);
    expect(v.getInt16(44, true)).toBe(32767);
    expect(v.getInt16(46, true)).toBe(-32768);
  });
});
