import type { LogEntry } from "../../log/schema";
import type { SttEngine, SttEvent } from "../types";
import { EngineError } from "../whisper/whisper-engine";
import { InterimTracker } from "./revisions";

/** Minimal shape of SpeechRecognition (absent from lib.dom). */
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  /** Present only in browsers that expose on-device recognition state. */
  processLocally?: boolean;
  onresult: ((e: SpeechRecognitionEvent) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionFactory = () => SpeechRecognitionLike;

export type WebSpeechProcessing = "on-device" | "cloud" | "unknown";
export type WebSpeechError = NonNullable<LogEntry["error"]>;

export interface WebSpeechResult {
  finalText: string;
  /** First interim or final result, ms since start(). */
  firstTextMs: number | null;
  /** Stop to last final result; 0 if the last final came before stop; null if no final arrived. */
  processingMs: number | null;
  /** Mean confidence of final results; null if none was reported. */
  confidence: number | null;
  interimCount: number;
  revisions: number;
  processing: WebSpeechProcessing;
  error: WebSpeechError | null;
}

const STOP_TIMEOUT_MS = 5000;
const RESTART_DELAY_MS = 250;
const MAX_EMPTY_RESTARTS = 5;

function defaultFactory(): SpeechRecognitionLike | null {
  const g = globalThis as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  const Ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

export function isWebSpeechSupported(): boolean {
  const g = globalThis as Record<string, unknown>;
  return typeof g.SpeechRecognition === "function" || typeof g.webkitSpeechRecognition === "function";
}

const UNSUPPORTED_CODES = new Set(["not-allowed", "service-not-allowed", "audio-capture"]);
/** Benign in continuous mode: recognition simply restarts. */
const BENIGN_CODES = new Set(["no-speech", "aborted"]);

type EventType = SttEvent["type"];
type Listener = (e: SttEvent) => void;
/** Final segments so far (in order) and the current interim text. */
export type TranscriptListener = (finals: string[], interim: string) => void;

interface FinalSegment {
  text: string;
  confidence: number;
}

export class WebSpeechEngine implements SttEngine {
  readonly id = "web-speech";
  readonly label = "Web Speech API";
  readonly mode = "live-only" as const;

  private readonly listeners = new Map<EventType, Set<Listener>>();
  private readonly tracker = new InterimTracker();
  private recognition: SpeechRecognitionLike | null = null;
  private origin = 0;
  private recording = false;
  private stopAt: number | null = null;
  private lastFinalAt: number | null = null;
  private firstTextMs: number | null = null;
  private error: WebSpeechError | null = null;
  private fatal = false;
  /** Finals from completed recognition sessions. */
  private committed: FinalSegment[] = [];
  /** Finals of the current session, by result index. */
  private session = new Map<number, FinalSegment>();
  private stopPromise: Promise<WebSpeechResult> | null = null;
  private settle: ((r: WebSpeechResult) => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private emptyRestarts = 0;
  private done = false;
  private result: WebSpeechResult | null = null;
  private transcriptListener: TranscriptListener | null = null;

  constructor(
    private readonly lang: string,
    private readonly factory: SpeechRecognitionFactory | null = null,
  ) {}

  async init(): Promise<void> {
    if (!this.factory && !isWebSpeechSupported()) {
      throw new EngineError("unsupported", "Web Speech API is not supported in this browser");
    }
  }

  /** Begins recognition; `tMs` origin is this call. */
  async start(): Promise<void> {
    if (this.recording || this.done) throw new EngineError("other", "WebSpeechEngine already started");
    const rec = this.factory ? this.factory() : defaultFactory();
    if (!rec) throw new EngineError("unsupported", "Web Speech API is not supported in this browser");
    this.recognition = rec;
    this.attach(rec);
    this.origin = performance.now();
    this.recording = true;
    try {
      rec.start();
    } catch (err) {
      this.recording = false;
      const name = err instanceof Error ? err.name : "";
      const kind = name === "NotAllowedError" || name === "NotSupportedError" ? "unsupported" : "other";
      throw new EngineError(kind, err instanceof Error ? err.message : String(err));
    }
  }

  /** Never rejects: errors are reported via `error` events and the result's `error` field. */
  stop(): Promise<WebSpeechResult> {
    if (this.stopPromise) return this.stopPromise;
    this.stopAt = performance.now();
    this.stopPromise = new Promise<WebSpeechResult>((resolve) => {
      this.settle = resolve;
      if (!this.recognition || !this.recording || this.done) {
        this.finish();
        return;
      }
      this.recording = false;
      if (this.restartTimer !== null) {
        // Between sessions: nothing is running, so there is nothing to wait for.
        this.clearRestart();
        this.finish();
        return;
      }
      this.timer = setTimeout(() => {
        try {
          this.recognition?.abort();
        } catch {
          // Ignore: already ended.
        }
        this.finish();
      }, STOP_TIMEOUT_MS);
      try {
        this.recognition.stop();
      } catch {
        this.finish();
      }
    });
    return this.stopPromise;
  }

  on(event: EventType, cb: Listener): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(cb);
  }

  /**
   * Receives the transcript split into final segments and interim text on every result. It is
   * separate from the `interim`/`final` events, which stay as logged for recordings.
   */
  onTranscript(cb: TranscriptListener | null): void {
    this.transcriptListener = cb;
  }

  dispose(): void {
    this.transcriptListener = null;
    this.recording = false;
    this.clearRestart();
    // A pending stop() resolves with what was gathered so far.
    if (this.stopPromise && !this.result) this.finish();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.clearRestart();
    const rec = this.recognition;
    if (rec) {
      rec.onresult = rec.onerror = rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore.
      }
    }
    this.recognition = null;
    this.done = true;
    this.listeners.clear();
  }

  private clearRestart(): void {
    if (this.restartTimer !== null) clearTimeout(this.restartTimer);
    this.restartTimer = null;
  }

  private now(): number {
    return performance.now() - this.origin;
  }

  private emit(e: SttEvent): void {
    for (const cb of this.listeners.get(e.type) ?? []) cb(e);
  }

  private attach(rec: SpeechRecognitionLike): void {
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => this.onResult(e);
    rec.onerror = (e) => this.onError(e);
    rec.onend = () => this.onEnd();
  }

  private allFinals(): FinalSegment[] {
    return [...this.committed, ...this.session.values()];
  }

  private joinText(extra: string): string {
    const parts = this.allFinals().map((s) => s.text.trim());
    parts.push(extra.trim());
    return parts.filter((p) => p.length > 0).join(" ");
  }

  private onResult(e: SpeechRecognitionEvent): void {
    if (this.done) return;
    const t = performance.now();
    this.emptyRestarts = 0;
    let interim = "";
    let sawFinal = false;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const result = e.results[i];
      const alt = result?.[0];
      if (!result || !alt) continue;
      if (result.isFinal) {
        this.session.set(i, { text: alt.transcript, confidence: alt.confidence });
        sawFinal = true;
      } else {
        interim += (interim ? " " : "") + alt.transcript.trim();
      }
    }
    if (sawFinal) this.lastFinalAt = t;
    const text = this.joinText(interim);
    if (text.length > 0) this.firstTextMs ??= t - this.origin;
    if (interim.length > 0) {
      this.tracker.push(text);
      this.emit({ type: "interim", text, tMs: t - this.origin });
    }
    this.transcriptListener?.(
      this.allFinals()
        .map((f) => f.text.trim())
        .filter((f) => f.length > 0),
      interim,
    );
  }

  private onError(e: SpeechRecognitionErrorEvent): void {
    if (this.done) return;
    const code = e.error;
    const benign = BENIGN_CODES.has(code);
    const kind = UNSUPPORTED_CODES.has(code) ? "unsupported" : "other";
    const message = e.message ? `${code}: ${e.message}` : code;
    if (!benign) {
      this.fatal = true;
      this.error ??= { kind, message };
    }
    this.emit({ type: "error", text: message, tMs: this.now(), meta: { kind } });
  }

  private onEnd(): void {
    if (this.done) return;
    if (this.recording && !this.fatal) {
      // A restart is already scheduled: a repeated end event must not schedule a second one.
      if (this.restartTimer !== null) return;
      // Chrome ends sessions on silence; keep the origin and accumulated text, and restart.
      this.committed.push(...this.session.values());
      this.session = new Map();
      if (this.emptyRestarts >= MAX_EMPTY_RESTARTS) {
        this.error ??= { kind: "other", message: "Recognition kept ending without results" };
        this.emit({ type: "error", text: this.error.message, tMs: this.now(), meta: { kind: "other" } });
      } else {
        this.emptyRestarts++;
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.recording || this.done) return;
          if (this.fatal) {
            // A fatal error arrived during the delay: stay stopped; stop() resolves at once.
            this.recording = false;
            return;
          }
          try {
            this.recognition?.start();
          } catch (err) {
            this.recording = false;
            this.error ??= { kind: "other", message: err instanceof Error ? err.message : String(err) };
            this.emit({ type: "error", text: this.error.message, tMs: this.now(), meta: { kind: "other" } });
          }
        }, RESTART_DELAY_MS);
        return;
      }
    }
    this.recording = false;
    if (this.stopPromise) this.finish();
    // Otherwise recognition ended on its own (fatal); stop() will resolve from the stored state.
  }

  private build(): WebSpeechResult {
    const finals = this.allFinals();
    const confs = finals.map((f) => f.confidence).filter((c) => c > 0);
    let processingMs: number | null = null;
    if (this.lastFinalAt !== null) {
      processingMs = this.stopAt === null ? 0 : Math.max(0, this.lastFinalAt - this.stopAt);
    }
    const pl = this.recognition?.processLocally;
    return {
      finalText: this.joinText(""),
      firstTextMs: this.firstTextMs,
      processingMs,
      confidence: confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null,
      interimCount: this.tracker.count,
      revisions: this.tracker.revisions,
      processing: typeof pl === "boolean" ? (pl ? "on-device" : "cloud") : "unknown",
      error: this.error,
    };
  }

  private finish(): void {
    if (this.result) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.done = true;
    this.committed.push(...this.session.values());
    this.session = new Map();
    const result = this.build();
    this.result = result;
    this.emit({ type: "final", text: result.finalText, tMs: this.now() });
    this.settle?.(result);
  }
}
