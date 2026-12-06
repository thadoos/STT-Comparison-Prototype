import type { AppliedCapture, AudioStats, CaptureSettings, ConstraintChoice } from "../types";
import workletUrl from "./recorder-worklet.ts?worker&url";
import { resampleTo16k } from "./resample";
import { computeStats } from "./stats";

export interface RecordingResult {
  pcm16k: Float32Array;
  nativeSampleRate: number;
  applied: AppliedCapture;
  stats: AudioStats;
  /** performance.now() when capture started. */
  startedAt: number;
}

const LEVEL_INTERVAL_MS = 50;

export function buildAudioConstraints(capture: CaptureSettings): MediaTrackConstraints {
  const constraints: MediaTrackConstraints = {};
  const set = (choice: ConstraintChoice): boolean | undefined => (choice === "default" ? undefined : choice === "on");
  const echo = set(capture.echoCancellation);
  const noise = set(capture.noiseSuppression);
  const agc = set(capture.autoGainControl);
  if (echo !== undefined) constraints.echoCancellation = echo;
  if (noise !== undefined) constraints.noiseSuppression = noise;
  if (agc !== undefined) constraints.autoGainControl = agc;
  return constraints;
}

function toBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export class Recorder {
  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private startedAt = 0;
  private applied: AppliedCapture | null = null;
  private isRecording = false;

  get recording(): boolean {
    return this.isRecording;
  }

  get stream(): MediaStream | null {
    return this.mediaStream;
  }

  async start(capture: CaptureSettings, onLevel: (rms: number, peak: number) => void): Promise<void> {
    if (this.isRecording) throw new Error("Recorder is already recording");
    this.isRecording = true;
    this.chunks = [];
    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: buildAudioConstraints(capture) });
      const track = this.mediaStream.getAudioTracks()[0];
      if (!track) throw new Error("No audio track available");
      const settings = track.getSettings();

      this.audioContext = new AudioContext();
      await this.audioContext.audioWorklet.addModule(workletUrl);
      this.applied = {
        echoCancellation: toBool(settings.echoCancellation),
        noiseSuppression: toBool(settings.noiseSuppression),
        autoGainControl: toBool(settings.autoGainControl),
        sampleRate: 16000,
        nativeSampleRate: this.audioContext.sampleRate,
      };

      this.source = this.audioContext.createMediaStreamSource(this.mediaStream);
      this.node = new AudioWorkletNode(this.audioContext, "recorder-processor", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      let sumSq = 0;
      let count = 0;
      let peak = 0;
      let lastEmit = performance.now();
      this.node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        const chunk = event.data;
        this.chunks.push(chunk);
        for (let i = 0; i < chunk.length; i++) {
          const s = chunk[i] ?? 0;
          sumSq += s * s;
          const a = Math.abs(s);
          if (a > peak) peak = a;
        }
        count += chunk.length;
        const now = performance.now();
        if (now - lastEmit >= LEVEL_INTERVAL_MS) {
          onLevel(count > 0 ? Math.sqrt(sumSq / count) : 0, peak);
          sumSq = 0;
          count = 0;
          peak = 0;
          lastEmit = now;
        }
      };
      this.source.connect(this.node);
      // Silent sink keeps the graph pulled in all browsers without audible echo.
      this.sink = this.audioContext.createGain();
      this.sink.gain.value = 0;
      this.node.connect(this.sink);
      this.sink.connect(this.audioContext.destination);
      await this.audioContext.resume();
      this.startedAt = performance.now();
    } catch (error) {
      await this.cleanup();
      this.isRecording = false;
      throw error;
    }
  }

  async stop(): Promise<RecordingResult> {
    if (!this.isRecording || !this.applied) throw new Error("Recorder is not recording");
    const applied = this.applied;
    const startedAt = this.startedAt;
    const nativeSampleRate = applied.nativeSampleRate;
    const chunks = this.chunks;
    await this.cleanup();
    this.isRecording = false;

    let total = 0;
    for (const c of chunks) total += c.length;
    const native = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      native.set(c, offset);
      offset += c.length;
    }
    const pcm16k = await resampleTo16k(native, nativeSampleRate);
    const stats: AudioStats = {
      ...computeStats(native, nativeSampleRate),
      durationMs: (pcm16k.length / 16000) * 1000,
    };
    return { pcm16k, nativeSampleRate, applied, stats, startedAt };
  }

  private async cleanup(): Promise<void> {
    if (this.node) this.node.port.onmessage = null;
    this.source?.disconnect();
    this.node?.disconnect();
    this.sink?.disconnect();
    this.mediaStream?.getTracks().forEach((t) => t.stop());
    const ctx = this.audioContext;
    this.source = null;
    this.node = null;
    this.sink = null;
    this.mediaStream = null;
    this.audioContext = null;
    this.chunks = [];
    this.applied = null;
    if (ctx && ctx.state !== "closed") await ctx.close();
  }
}
