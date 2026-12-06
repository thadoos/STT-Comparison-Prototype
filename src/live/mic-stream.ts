import { buildAudioConstraints } from "../audio/recorder";
import workletUrl from "../audio/recorder-worklet.ts?worker&url";
import type { CaptureSettings } from "../types";
import { LinearResampler } from "./resampler";

export const LIVE_RATE = 16000;

/**
 * Continuous microphone capture delivering 16 kHz mono Float32 chunks. Asks for a 16 kHz
 * AudioContext; where the browser refuses (or ignores the rate) it captures at the native rate
 * and resamples on the fly.
 */
export class MicStream {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private stopped = false;

  /** The capture rate before resampling; set once started. */
  nativeRate = 0;

  async start(capture: CaptureSettings, onAudio: (pcm16k: Float32Array) => void): Promise<void> {
    this.stopped = false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: buildAudioConstraints(capture) });
      if (this.stopped) throw new DOMException("Stopped", "AbortError");
      const { ctx, source } = this.openContext(this.stream);
      this.ctx = ctx;
      this.source = source;
      this.nativeRate = ctx.sampleRate;
      await ctx.audioWorklet.addModule(workletUrl);
      if (this.stopped) throw new DOMException("Stopped", "AbortError");
      const resampler = ctx.sampleRate === LIVE_RATE ? null : new LinearResampler(ctx.sampleRate, LIVE_RATE);
      this.node = new AudioWorkletNode(ctx, "recorder-processor", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      this.node.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (this.stopped) return;
        onAudio(resampler ? resampler.process(e.data) : e.data);
      };
      source.connect(this.node);
      // Silent sink keeps the graph pulled in all browsers without audible echo.
      this.sink = ctx.createGain();
      this.sink.gain.value = 0;
      this.node.connect(this.sink);
      this.sink.connect(ctx.destination);
      await ctx.resume();
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  /** Releases the microphone, worklet and audio context. Safe to call more than once. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.node) this.node.port.onmessage = null;
    this.source?.disconnect();
    this.node?.disconnect();
    this.sink?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    const ctx = this.ctx;
    this.ctx = null;
    this.source = null;
    this.node = null;
    this.sink = null;
    this.stream = null;
    if (ctx && ctx.state !== "closed") {
      try {
        await ctx.close();
      } catch {
        // Already closing.
      }
    }
  }

  private openContext(stream: MediaStream): { ctx: AudioContext; source: MediaStreamAudioSourceNode } {
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext({ sampleRate: LIVE_RATE });
      // Firefox refuses to connect a stream at a different rate.
      return { ctx, source: ctx.createMediaStreamSource(stream) };
    } catch {
      if (ctx) void ctx.close().catch(() => {});
    }
    ctx = new AudioContext();
    return { ctx, source: ctx.createMediaStreamSource(stream) };
  }
}
