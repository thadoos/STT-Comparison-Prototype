/** Streaming linear-interpolation resampler for mono Float32 audio (no anti-alias filter). */
export class LinearResampler {
  private readonly step: number;
  /** Position of the next output sample in input samples, relative to the next chunk's first sample. */
  private pos = 0;
  /** Last sample of the previous chunk (position -1). */
  private prev = 0;

  constructor(
    readonly fromRate: number,
    readonly toRate: number,
  ) {
    if (fromRate <= 0 || toRate <= 0) throw new Error("Sample rates must be positive");
    this.step = fromRate / toRate;
  }

  process(input: Float32Array): Float32Array {
    if (this.fromRate === this.toRate) return input.slice();
    const n = input.length;
    if (n === 0) return new Float32Array(0);
    const out = new Float32Array(Math.max(0, Math.floor((n - 1 - this.pos) / this.step) + 1));
    let count = 0;
    let pos = this.pos;
    while (pos <= n - 1 && count < out.length) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const a = i < 0 ? this.prev : (input[i] ?? 0);
      const b = frac > 0 ? (input[i + 1] ?? a) : a;
      out[count++] = a + (b - a) * frac;
      pos += this.step;
    }
    this.pos = pos - n;
    this.prev = input[n - 1] ?? 0;
    return count === out.length ? out : out.slice(0, count);
  }
}
