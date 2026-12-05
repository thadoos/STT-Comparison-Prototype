const HEADER_BYTES = 44;

function writeTag(view: DataView, offset: number, tag: string): void {
  for (let i = 0; i < tag.length; i++) view.setUint8(offset + i, tag.charCodeAt(i));
}

/** Encodes mono Float32 PCM as a 16-bit PCM WAV blob. Samples are clamped to int16 range. */
export function encodeWav(pcm: Float32Array, sampleRate: number): Blob {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(buf);
  writeTag(view, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeTag(view, 8, "WAVE");
  writeTag(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(view, 36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.round((pcm[i] ?? 0) * 32768);
    view.setInt16(HEADER_BYTES + i * 2, Math.max(-32768, Math.min(32767, v)), true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** Decodes a 16-bit PCM mono WAV (as produced by encodeWav). */
export function decodeWav(buf: ArrayBuffer): { pcm: Float32Array; sampleRate: number } {
  const view = new DataView(buf);
  const tag = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(o + i)));
  if (buf.byteLength < HEADER_BYTES || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("Not a WAV file");
  }
  const sampleRate = view.getUint32(24, true);
  let offset = 12;
  while (offset + 8 <= buf.byteLength) {
    const size = view.getUint32(offset + 4, true);
    if (tag(offset) === "data") {
      const start = offset + 8;
      const count = Math.floor(Math.min(size, buf.byteLength - start) / 2);
      const pcm = new Float32Array(count);
      for (let i = 0; i < count; i++) pcm[i] = view.getInt16(start + i * 2, true) / 32768;
      return { pcm, sampleRate };
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAV data chunk not found");
}
