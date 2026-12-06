/**
 * Energy-based voice activity detection that cuts a continuous 16 kHz mono stream into
 * utterances. Pure: no audio APIs, no timers; time is counted in samples.
 */

export interface SegmenterOptions {
  sampleRate: number;
  /** Analysis frame length. */
  frameMs: number;
  /** Consecutive loud frames needed before speech starts. */
  startMs: number;
  /** Audio kept from before the start frames. */
  preRollMs: number;
  /** Quiet time that ends an utterance. */
  endSilenceMs: number;
  /** An utterance (pre-roll included) is committed at this length. */
  maxUtteranceMs: number;
  /** Trailing silence kept in an ended utterance. */
  tailMs: number;
  /** The threshold never drops below this level. */
  minThresholdDbfs: number;
  /** Threshold above the tracked noise floor. */
  thresholdRatioDb: number;
  /**
   * The noise floor starts at the first frame's level, capped here, so speech that begins at once
   * is still detected while a noisy room is not mistaken for speech.
   */
  initialFloorMaxDbfs: number;
  /** Smoothing of the noise floor when the level falls (fast) or rises (slow), per frame. */
  floorFallAlpha: number;
  floorRiseAlpha: number;
}

export const DEFAULT_SEGMENTER_OPTIONS: SegmenterOptions = {
  sampleRate: 16000,
  frameMs: 20,
  startMs: 200,
  preRollMs: 300,
  endSilenceMs: 700,
  maxUtteranceMs: 25000,
  tailMs: 300,
  minThresholdDbfs: -50,
  thresholdRatioDb: 10,
  initialFloorMaxDbfs: -40,
  floorFallAlpha: 0.2,
  floorRiseAlpha: 0.01,
};

export type EndReason = "silence" | "max" | "flush";

export type SegmentEvent =
  | { type: "start" }
  | {
      type: "end";
      reason: EndReason;
      audio: Float32Array;
      /** Time of frames above the threshold in the utterance. */
      speechMs: number;
      /** Quiet time at the end of the utterance before trimming; how long ago speech stopped. */
      trailingSilenceMs: number;
    };

export function dbfsToRms(db: number): number {
  return 10 ** (db / 20);
}

export function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  return samples.length > 0 ? Math.sqrt(sum / samples.length) : 0;
}

export class Segmenter {
  private readonly o: SegmenterOptions;
  private readonly frameSamples: number;
  private readonly startFrames: number;
  private readonly historyFrames: number;
  private readonly endFrames: number;
  private readonly tailFrames: number;
  private readonly minThreshold: number;
  private readonly ratio: number;

  /** Partial frame carried over between pushes. */
  private readonly partial: Float32Array;
  private partialFill = 0;
  /** Recent frames while idle, for the pre-roll. */
  private history: Float32Array[] = [];
  private candidate = 0;
  private floor: number | null = null;

  /** Active utterance audio. */
  private readonly buffer: Float32Array;
  private length = 0;
  private inUtterance = false;
  private speechFrames = 0;
  private silentFrames = 0;

  constructor(options: Partial<SegmenterOptions> = {}) {
    this.o = { ...DEFAULT_SEGMENTER_OPTIONS, ...options };
    const perMs = this.o.sampleRate / 1000;
    this.frameSamples = Math.round(this.o.frameMs * perMs);
    const frames = (ms: number) => Math.max(1, Math.round(ms / this.o.frameMs));
    this.startFrames = frames(this.o.startMs);
    this.historyFrames = frames(this.o.preRollMs) + this.startFrames;
    this.endFrames = frames(this.o.endSilenceMs);
    this.tailFrames = Math.round(this.o.tailMs / this.o.frameMs);
    this.minThreshold = dbfsToRms(this.o.minThresholdDbfs);
    this.ratio = dbfsToRms(this.o.thresholdRatioDb);
    this.partial = new Float32Array(this.frameSamples);
    const maxFrames = Math.max(this.historyFrames, Math.floor(this.o.maxUtteranceMs / this.o.frameMs));
    this.buffer = new Float32Array(maxFrames * this.frameSamples);
  }

  /** True while an utterance is open. */
  get active(): boolean {
    return this.inUtterance;
  }

  /** Samples in the open utterance (0 when idle). */
  get utteranceSamples(): number {
    return this.inUtterance ? this.length : 0;
  }

  /** Speech time in the open utterance. */
  get speechMs(): number {
    return this.inUtterance ? this.speechFrames * this.o.frameMs : 0;
  }

  /** Current speech threshold (RMS). */
  get threshold(): number {
    return Math.max(this.minThreshold, (this.floor ?? 0) * this.ratio);
  }

  get noiseFloor(): number | null {
    return this.floor;
  }

  /** A copy of the open utterance audio. */
  current(): Float32Array {
    return this.buffer.slice(0, this.utteranceSamples);
  }

  /** Feeds samples of any length; returns the events they caused, in order. */
  push(samples: Float32Array): SegmentEvent[] {
    const events: SegmentEvent[] = [];
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(this.frameSamples - this.partialFill, samples.length - offset);
      this.partial.set(samples.subarray(offset, offset + take), this.partialFill);
      this.partialFill += take;
      offset += take;
      if (this.partialFill === this.frameSamples) {
        this.partialFill = 0;
        this.frame(this.partial.slice(), events);
      }
    }
    return events;
  }

  /** Ends an open utterance at once (for example when capture stops). */
  flush(): SegmentEvent[] {
    if (!this.inUtterance) return [];
    return [this.close("flush")];
  }

  /** Drops all state, the noise floor included. */
  reset(): void {
    this.partialFill = 0;
    this.history = [];
    this.candidate = 0;
    this.floor = null;
    this.length = 0;
    this.inUtterance = false;
    this.speechFrames = 0;
    this.silentFrames = 0;
  }

  private frame(frame: Float32Array, events: SegmentEvent[]): void {
    const rms = rmsOf(frame);
    if (!this.inUtterance) {
      // The floor follows quiet quickly and loud slowly, so a short loud onset barely moves it.
      this.floor ??= Math.min(rms, dbfsToRms(this.o.initialFloorMaxDbfs));
      const loud = rms > this.threshold;
      const alpha = rms < this.floor ? this.o.floorFallAlpha : this.o.floorRiseAlpha;
      this.floor += alpha * (rms - this.floor);
      this.history.push(frame);
      if (this.history.length > this.historyFrames) this.history.shift();
      this.candidate = loud ? this.candidate + 1 : 0;
      if (this.candidate >= this.startFrames) {
        this.open(this.history, this.startFrames);
        this.history = [];
        this.candidate = 0;
        events.push({ type: "start" });
      }
      return;
    }

    const loud = rms > this.threshold;
    this.append(frame);
    if (loud) {
      this.speechFrames++;
      this.silentFrames = 0;
    } else {
      this.silentFrames++;
    }
    if (this.silentFrames >= this.endFrames) {
      events.push(this.close("silence"));
      return;
    }
    if (this.length + this.frameSamples > this.buffer.length) {
      events.push(this.close("max"));
      // Speech that runs on continues in a new utterance without pre-roll (it is already committed).
      if (loud) {
        this.open([], 0);
        events.push({ type: "start" });
      }
    }
  }

  private open(frames: Float32Array[], speechFrames: number): void {
    this.inUtterance = true;
    this.length = 0;
    this.silentFrames = 0;
    this.speechFrames = speechFrames;
    for (const f of frames) this.append(f);
  }

  private append(frame: Float32Array): void {
    this.buffer.set(frame, this.length);
    this.length += frame.length;
  }

  private close(reason: EndReason): SegmentEvent {
    const trailingSilenceMs = this.silentFrames * this.o.frameMs;
    const trim = Math.max(0, this.silentFrames - this.tailFrames) * this.frameSamples;
    const audio = this.buffer.slice(0, Math.max(0, this.length - trim));
    const speechMs = this.speechFrames * this.o.frameMs;
    this.inUtterance = false;
    this.length = 0;
    this.speechFrames = 0;
    this.silentFrames = 0;
    return { type: "end", reason, audio, speechMs, trailingSilenceMs };
  }
}
