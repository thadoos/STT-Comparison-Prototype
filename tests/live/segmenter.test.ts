import { describe, expect, it } from "vitest";
import { dbfsToRms, Segmenter, type SegmentEvent } from "../../src/live/segmenter";

const RATE = 16000;
const ms = (n: number) => Math.round((n * RATE) / 1000);

/** A tone whose RMS is `db` dBFS. */
function tone(durationMs: number, db: number): Float32Array {
  const amp = dbfsToRms(db) * Math.SQRT2;
  const out = new Float32Array(ms(durationMs));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return out;
}

/** Deterministic noise whose RMS is about `db` dBFS. */
function noise(durationMs: number, db: number, seed = 1): Float32Array {
  const amp = dbfsToRms(db) * Math.sqrt(3);
  const out = new Float32Array(ms(durationMs));
  let x = seed;
  for (let i = 0; i < out.length; i++) {
    x = (x * 1664525 + 1013904223) % 4294967296;
    out[i] = amp * ((x / 4294967296) * 2 - 1);
  }
  return out;
}

/** Feeds `audio` in uneven chunks, like an audio worklet would. */
function feed(seg: Segmenter, audio: Float32Array): SegmentEvent[] {
  const events: SegmentEvent[] = [];
  for (let i = 0; i < audio.length; i += 128 + (i % 3) * 64) {
    events.push(...seg.push(audio.subarray(i, Math.min(audio.length, i + 128 + (i % 3) * 64))));
  }
  return events;
}

function ends(events: SegmentEvent[]) {
  return events.filter((e): e is Extract<SegmentEvent, { type: "end" }> => e.type === "end");
}

describe("Segmenter", () => {
  it("stays idle on silence and quiet room noise", () => {
    const seg = new Segmenter();
    expect(feed(seg, new Float32Array(ms(3000)))).toEqual([]);
    expect(feed(seg, noise(3000, -62))).toEqual([]);
    expect(seg.active).toBe(false);
  });

  it("ignores a blip shorter than the start time", () => {
    const seg = new Segmenter();
    const events = [...feed(seg, noise(1000, -70)), ...feed(seg, tone(120, -20)), ...feed(seg, noise(1500, -70))];
    expect(events).toEqual([]);
  });

  it("starts after 200 ms of speech, keeps pre-roll and ends after 700 ms of silence", () => {
    const seg = new Segmenter();
    feed(seg, noise(1000, -70));
    const startEvents = feed(seg, tone(200, -20));
    expect(startEvents).toEqual([{ type: "start" }]);
    expect(seg.active).toBe(true);
    // 300 ms pre-roll plus the 200 ms that triggered the start.
    expect(seg.utteranceSamples).toBe(ms(500));
    feed(seg, tone(1300, -20));
    expect(seg.speechMs).toBe(1500);
    expect(feed(seg, noise(680, -70))).toEqual([]);
    const events = feed(seg, noise(40, -70));
    const [end] = ends(events);
    expect(end).toBeDefined();
    expect(end?.reason).toBe("silence");
    expect(end?.speechMs).toBe(1500);
    expect(end?.trailingSilenceMs).toBe(700);
    // Pre-roll + speech + 300 ms of the trailing silence.
    expect(end?.audio.length).toBe(ms(300 + 1500 + 300));
    expect(seg.active).toBe(false);
    // The pre-roll is the quiet audio before the onset.
    expect(Math.abs(end?.audio[ms(100)] ?? 1)).toBeLessThan(0.01);
  });

  it("force-commits at the maximum length and continues ongoing speech", () => {
    const seg = new Segmenter({ maxUtteranceMs: 2000 });
    feed(seg, noise(500, -70));
    const events = feed(seg, tone(3000, -20));
    const types = events.map((e) => (e.type === "end" ? `end:${e.reason}` : e.type));
    expect(types).toEqual(["start", "end:max", "start"]);
    const [end] = ends(events);
    expect(end?.audio.length).toBe(ms(2000));
    expect(seg.active).toBe(true);
  });

  it("flush ends an open utterance", () => {
    const seg = new Segmenter();
    feed(seg, tone(600, -20));
    const [end] = ends(seg.flush());
    expect(end?.reason).toBe("flush");
    expect(seg.flush()).toEqual([]);
  });

  it("adapts the threshold to a noisy floor", () => {
    const seg = new Segmenter();
    // Steady noise at -35 dBFS is well above the absolute minimum but is not speech.
    expect(feed(seg, noise(3000, -35))).toEqual([]);
    expect(seg.threshold).toBeGreaterThan(dbfsToRms(-30));
    // Speech only 4 dB above the noise does not start an utterance.
    expect(feed(seg, tone(500, -31))).toEqual([]);
    feed(seg, noise(1000, -35, 7));
    // Clear speech does.
    expect(feed(seg, tone(400, -15)).map((e) => e.type)).toEqual(["start"]);
    // And it ends when the level falls back to the noise.
    expect(ends(feed(seg, noise(800, -35, 9)))).toHaveLength(1);
  });

  it("keeps the absolute minimum threshold in a silent room", () => {
    const seg = new Segmenter();
    feed(seg, new Float32Array(ms(1000)));
    expect(seg.threshold).toBeCloseTo(dbfsToRms(-50), 6);
    expect(feed(seg, tone(300, -45)).map((e) => e.type)).toEqual(["start"]);
  });
});
