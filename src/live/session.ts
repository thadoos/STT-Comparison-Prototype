import { WebSpeechEngine } from "../engines/web-speech/web-speech-engine";
import type { WhisperEngine } from "../engines/whisper/whisper-engine";
import { getEntry } from "../models/catalogue";
import { BACKEND_LABELS, variantKey, type WhisperVariant } from "../models/variant";
import type { CaptureSettings, WhisperVariantKey } from "../types";
import { isHallucination, shouldDecode, toDbfs, type AudioMeasure } from "./filter";
import { LIVE_RATE, MicStream } from "./mic-stream";
import { DecodeScheduler, type DecodeJob, type DecodeOutcome } from "./scheduler";
import { rmsOf, Segmenter } from "./segmenter";

/** New audio needed in an open utterance before the next partial decode. */
export const PARTIAL_STEP_MS = 700;
const WARMUP_SAMPLES = LIVE_RATE;
const LEVEL_INTERVAL_MS = 50;
/** Web Speech error codes that only mean silence or a restart. */
const BENIGN = /^(no-speech|aborted)\b/;

export type LivePhase = "loading" | "warming" | "listening" | "finishing";

export interface LiveStats {
  /** Model load in ms; 0 when the model was already loaded. */
  loadMs: number | null;
  /** Last decode, posting to the worker until the text arrived. */
  decodeMs: number | null;
  /** End of speech to committed text, for the last utterance. */
  endToFinalMs: number | null;
  /** Last decode time over its audio duration. */
  rtf: number | null;
}

export interface LiveCallbacks {
  phase(phase: LivePhase, progress?: number | null): void;
  speech(active: boolean): void;
  partial(id: number, text: string): void;
  /** Empty text removes the line. */
  commit(id: number, text: string): void;
  stats(patch: Partial<LiveStats>): void;
  level(rms: number): void;
  /** The session has released the microphone and the engine is idle. `error` is null on a clean stop. */
  ended(error: string | null): void;
}

export interface LiveSession {
  start(): Promise<void>;
  /** With `finish`, utterances already heard are still transcribed before the session ends. */
  stop(finish: boolean): void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function micErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access was refused. Allow microphone access for this site and try again.";
  }
  if (name === "NotFoundError") return "No microphone was found.";
  return `The microphone could not start: ${errorText(err)}`;
}

export interface WhisperLiveDeps {
  engine: WhisperEngine;
  /** The model and the backend it runs on. */
  variant: WhisperVariant;
  capture: CaptureSettings;
  isCached(variant: WhisperVariantKey): Promise<boolean>;
  /** Decode timeout for audio of this length (the queue's timeout rule). */
  timeoutMs(durationMs: number): number;
}

interface UtteranceMeta extends AudioMeasure {
  /** performance.now() when speech stopped. */
  endSpeechAt: number;
}

/**
 * Whisper in utterance-streaming mode: voice activity detection cuts the stream into utterances,
 * the open utterance is decoded again as it grows (partials), and each ended one is decoded once
 * more and committed. One decode runs at a time.
 */
export class WhisperLive implements LiveSession {
  private readonly mic = new MicStream();
  private readonly seg = new Segmenter();
  private readonly sched = new DecodeScheduler((PARTIAL_STEP_MS * LIVE_RATE) / 1000);
  private readonly meta = new Map<number, UtteranceMeta>();
  private state: "idle" | "loading" | "running" | "finishing" | "ended" = "idle";
  private decoding: Promise<void> | null = null;
  /** True during the warm-up decode, which is left to finish when stopping. */
  private warming = false;
  private levelSum = 0;
  private levelCount = 0;
  private lastLevel = 0;

  constructor(
    private readonly deps: WhisperLiveDeps,
    private readonly cb: LiveCallbacks,
  ) {}

  async start(): Promise<void> {
    const { engine, variant } = this.deps;
    const label = `${getEntry(variant.model).label} (${BACKEND_LABELS[variant.backend]})`;
    this.state = "loading";
    this.cb.phase("loading", null);
    try {
      if (!(await this.deps.isCached(variantKey(variant.model, variant.backend)))) {
        this.end(`${label} is not downloaded. Download it in Models first.`);
        return;
      }
      if (this.isStopping()) return this.end(null);
      const { loadMs } = await engine.load(variant, (loaded, total) => {
        if (this.state === "loading") this.cb.phase("loading", total > 0 ? Math.min(1, loaded / total) : null);
      });
      this.cb.stats({ loadMs });
      if (this.isStopping()) return this.end(null);
      if (loadMs > 0) {
        // The first decode after a load compiles kernels; do it before listening.
        this.cb.phase("warming");
        this.warming = true;
        try {
          await engine.transcribe(new Float32Array(WARMUP_SAMPLES), {
            durationMs: 1000,
            timeoutMs: this.deps.timeoutMs(1000),
          });
        } finally {
          this.warming = false;
        }
        if (this.isStopping()) return this.end(null);
      }
    } catch (err) {
      return this.end(this.isStopping() ? null : `${label} could not start: ${errorText(err)}`);
    }
    try {
      await this.mic.start(this.deps.capture, (pcm) => this.onAudio(pcm));
    } catch (err) {
      return this.end(this.isStopping() ? null : micErrorMessage(err));
    }
    if (this.isStopping()) return this.end(null);
    this.state = "running";
    this.lastLevel = performance.now();
    this.cb.phase("listening");
  }

  stop(finish: boolean): void {
    if (this.state === "ended") return;
    if (this.state === "finishing") {
      if (!finish) {
        this.sched.reset();
        this.pump();
      }
      return;
    }
    const wasLoading = this.state === "loading" || this.state === "idle";
    this.state = "finishing";
    void this.mic.stop();
    this.cb.speech(false);
    this.cb.level(0);
    if (wasLoading) {
      // Abandon a load in progress (the worker is reset); start() then ends the session.
      // A warm-up decode is short and is left to finish.
      if (!this.warming) void this.deps.engine.stop();
      return;
    }
    this.cb.phase("finishing");
    if (finish) {
      for (const e of this.seg.flush()) {
        if (e.type === "end") this.onEnd(e.audio, e.speechMs, e.trailingSilenceMs);
      }
    } else {
      this.sched.reset();
    }
    this.pump();
  }

  private isStopping(): boolean {
    return this.state === "finishing" || this.state === "ended";
  }

  private onAudio(pcm: Float32Array): void {
    if (this.state !== "running") return;
    this.trackLevel(pcm);
    for (const e of this.seg.push(pcm)) {
      if (e.type === "start") {
        this.sched.begin();
        this.cb.speech(true);
      } else {
        this.onEnd(e.audio, e.speechMs, e.trailingSilenceMs);
        if (e.reason !== "max") this.cb.speech(false);
      }
    }
    if (this.seg.active) this.sched.update(this.seg.utteranceSamples);
    this.pump();
  }

  private onEnd(audio: Float32Array, speechMs: number, trailingSilenceMs: number): void {
    const id = this.sched.end(audio);
    if (id === null) return;
    this.meta.set(id, { speechMs, rmsDbfs: toDbfs(rmsOf(audio)), endSpeechAt: performance.now() - trailingSilenceMs });
  }

  private trackLevel(pcm: Float32Array): void {
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += (pcm[i] ?? 0) ** 2;
    this.levelSum += sum;
    this.levelCount += pcm.length;
    const now = performance.now();
    if (now - this.lastLevel >= LEVEL_INTERVAL_MS) {
      this.cb.level(this.levelCount > 0 ? Math.sqrt(this.levelSum / this.levelCount) : 0);
      this.levelSum = 0;
      this.levelCount = 0;
      this.lastLevel = now;
    }
  }

  /** Starts the next due decode, if none is in flight. */
  private pump(): void {
    if (this.state !== "running" && this.state !== "finishing") return;
    while (!this.decoding) {
      const job = this.sched.take();
      if (!job) break;
      const audio = job.audio ?? this.seg.current();
      const m: AudioMeasure =
        job.kind === "final"
          ? (this.meta.get(job.utterance) ?? { speechMs: 0, rmsDbfs: -120 })
          : { speechMs: this.seg.speechMs, rmsDbfs: toDbfs(rmsOf(audio)) };
      if (audio.length === 0 || !shouldDecode(m)) {
        this.apply(this.sched.complete(job.seq, ""), m);
        continue;
      }
      this.decoding = this.decode(job, audio, m).finally(() => {
        this.decoding = null;
        this.pump();
      });
    }
    if (this.state === "finishing" && !this.decoding && !this.sched.pending) this.end(null);
  }

  private async decode(job: DecodeJob, audio: Float32Array, m: AudioMeasure): Promise<void> {
    const durationMs = (audio.length / LIVE_RATE) * 1000;
    let result: { text: string; processingMs: number };
    try {
      result = await this.deps.engine.transcribe(audio, { durationMs, timeoutMs: this.deps.timeoutMs(durationMs) });
    } catch (err) {
      this.sched.fail(job.seq);
      if (this.state !== "ended") this.fail(`Transcription failed: ${errorText(err)}`);
      return;
    }
    const outcome = this.sched.complete(job.seq, result.text);
    this.cb.stats({ decodeMs: result.processingMs, rtf: result.processingMs / durationMs });
    this.apply(outcome, m);
  }

  private apply(outcome: DecodeOutcome | null, m: AudioMeasure): void {
    if (!outcome || this.state === "ended") return;
    const text = outcome.text.trim();
    const keep = !isHallucination(text, m);
    if (outcome.kind === "partial") {
      if (keep) this.cb.partial(outcome.utterance, text);
      return;
    }
    const meta = this.meta.get(outcome.utterance);
    this.meta.delete(outcome.utterance);
    this.cb.commit(outcome.utterance, keep ? text : "");
    if (keep && meta) this.cb.stats({ endToFinalMs: performance.now() - meta.endSpeechAt });
  }

  private fail(message: string): void {
    this.sched.reset();
    this.end(message);
  }

  private end(error: string | null): void {
    if (this.state === "ended") return;
    this.state = "ended";
    this.sched.reset();
    this.seg.reset();
    this.meta.clear();
    this.cb.speech(false);
    this.cb.level(0);
    void this.mic.stop().finally(() => this.cb.ended(error));
  }
}

/** Web Speech in continuous interim mode: interim text is the partial, final results commit. */
export class WebSpeechLive implements LiveSession {
  private engine: WebSpeechEngine | null = null;
  private committed = 0;
  /** Line id of the partial on show, if any. */
  private partialId: number | null = null;
  private ended = false;
  private stopping = false;

  constructor(
    private readonly lang: string,
    private readonly cb: LiveCallbacks,
  ) {}

  async start(): Promise<void> {
    const engine = new WebSpeechEngine(this.lang);
    this.engine = engine;
    this.cb.phase("loading", null);
    engine.onTranscript((finals, interim) => this.onTranscript(finals, interim));
    engine.on("error", (e) => {
      const text = e.text ?? "error";
      if (BENIGN.test(text)) return;
      this.finish(`Web Speech stopped: ${text}`);
    });
    try {
      await engine.init();
      await engine.start();
    } catch (err) {
      this.finish(`Web Speech could not start: ${errorText(err)}`);
      return;
    }
    if (this.stopping) return;
    this.cb.phase("listening");
  }

  stop(): void {
    if (this.stopping || this.ended) return;
    this.stopping = true;
    this.cb.phase("finishing");
    const engine = this.engine;
    if (!engine) return this.finish(null);
    // stop() never rejects and resolves within its own timeout.
    void engine.stop().then(() => this.finish(null));
  }

  private onTranscript(finals: string[], interim: string): void {
    if (this.ended) return;
    // A final takes over the id of the partial it replaces.
    for (let i = this.committed; i < finals.length; i++) this.cb.commit(i + 1, finals[i] ?? "");
    this.committed = finals.length;
    const id = this.committed + 1;
    const text = interim.trim();
    if (this.partialId !== null && this.partialId > this.committed && (text.length === 0 || this.partialId !== id)) {
      this.cb.commit(this.partialId, "");
    }
    this.partialId = text.length > 0 ? id : null;
    if (text.length > 0) this.cb.partial(id, text);
    this.cb.speech(text.length > 0);
  }

  private finish(error: string | null): void {
    if (this.ended) return;
    this.ended = true;
    this.stopping = true;
    this.engine?.dispose();
    this.engine = null;
    this.cb.speech(false);
    this.cb.ended(error);
  }
}
