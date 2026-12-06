import { Recorder, type RecordingResult } from "../audio/recorder";
import { encodeWav } from "../audio/wav";
import { WebSpeechEngine, type WebSpeechResult } from "../engines/web-speech/web-speech-engine";
import { buildEntry } from "../log/entry";
import type { DeviceInfo, LogEntry } from "../log/schema";
import { runKey, type AppState, type Store } from "../state/store";
import { DEFAULT_TAGS, type AppliedCapture, type AudioStats, type Clip, type ClipTags, type VariantKey } from "../types";

export interface RecordingDeps {
  store: Store<AppState>;
  announce(message: string): void;
  device(): DeviceInfo;
  /** Stores the clip, queues its replay models and starts the runner. */
  saveClip(clip: Clip): Promise<void>;
  /** Stores a log entry and adds it to the state. */
  addEntry(entry: LogEntry): Promise<void>;
  /** The next script sentence, called after a clip recorded from the script is saved. */
  nextScriptSentence?(): string;
}

export interface NewClipInput {
  pcm16k: Float32Array;
  stats: AudioStats;
  capture: AppliedCapture;
  models: VariantKey[];
  referenceText?: string;
  /** Defaults to `DEFAULT_TAGS`. */
  tags?: ClipTags;
}

/** The clip fields for a recording read from the script: the sentence is the reference text and the clip is a sentence. */
export function scriptInput(sentence: string | null): Pick<NewClipInput, "referenceText" | "tags"> {
  return sentence === null ? {} : { referenceText: sentence, tags: { ...DEFAULT_TAGS, type: "sentence" } };
}

/** Builds the clip for a finished capture: next index, default tags, 16 kHz WAV. */
export function buildClip(store: Store<AppState>, input: NewClipInput): Clip {
  const { clips, sessionId } = store.get();
  return {
    id: crypto.randomUUID(),
    sessionId,
    index: clips.reduce((max, c) => Math.max(max, c.index), 0) + 1,
    createdAt: new Date().toISOString(),
    wav: encodeWav(input.pcm16k, 16000),
    stats: input.stats,
    capture: input.capture,
    referenceText: input.referenceText ?? "",
    tags: { ...(input.tags ?? DEFAULT_TAGS) },
    models: input.models,
  };
}

const ELAPSED_INTERVAL_MS = 250;
/** Web Speech error codes that only mean silence or a restart. */
const BENIGN = /^(no-speech|aborted)\b/;

function micErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access was refused. Allow microphone access for this site and try again.";
  }
  if (name === "NotFoundError") return "No microphone was found.";
  return `Recording could not start: ${err instanceof Error ? err.message : String(err)}`;
}

interface LiveSession {
  engine: WebSpeechEngine | null;
  events: LogEntry["events"];
  startError: string | null;
  /** Resolves once start() has settled, so stop() never races it. */
  ready: Promise<void>;
}

/** Click to start, click to stop recording, with Web Speech running live alongside. */
export function createRecordingController(deps: RecordingDeps): { toggle(): void } {
  const { store, announce } = deps;
  let recorder: Recorder | null = null;
  let live: LiveSession | null = null;
  let models: VariantKey[] = [];
  let startedAtIso = "";
  /** The script sentence being read for this recording, or null when recording freely. */
  let scripted: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function startLive(lang: string): LiveSession {
    const engine = new WebSpeechEngine(lang);
    const session: LiveSession = { engine, events: [], startError: null, ready: Promise.resolve() };
    for (const type of ["interim", "final", "error", "status"] as const) {
      engine.on(type, (e) => {
        session.events.push(e.text === undefined ? { type: e.type, tMs: e.tMs } : { type: e.type, tMs: e.tMs, text: e.text });
        if (e.type === "interim") store.set({ liveText: e.text ?? "" });
        if (e.type === "error" && e.text && !BENIGN.test(e.text)) {
          store.set({ liveError: `Web Speech reported an error (${e.text}). Recording continues.` });
        }
      });
    }
    session.ready = engine.start().catch((err: unknown) => {
      session.startError = err instanceof Error ? err.message : String(err);
      session.engine = null;
      engine.dispose();
      store.set({ liveError: "Web Speech could not start, so this clip has no Web Speech result. Recording continues." });
      announce("Web Speech could not start. Recording continues without it.");
    });
    return session;
  }

  async function start(): Promise<void> {
    const s = store.get();
    models = s.settings.selectedModels.filter((m) => m !== "web-speech" || s.webSpeechSupported);
    scripted = s.script.on ? s.script.sentence : null;
    store.set({ micBusy: true, liveText: "", liveError: null, elapsedMs: 0, level: 0 });
    const rec = new Recorder();
    try {
      await rec.start(s.settings.capture, (rms) => store.set({ level: rms }));
    } catch (err) {
      store.set({ micBusy: false });
      announce(micErrorMessage(err));
      return;
    }
    recorder = rec;
    startedAtIso = new Date().toISOString();
    const t0 = performance.now();
    store.set({ recording: true, micBusy: false });
    timer = setInterval(() => store.set({ elapsedMs: performance.now() - t0 }), ELAPSED_INTERVAL_MS);
    announce("Recording started.");
    live = models.includes("web-speech") ? startLive(s.settings.webSpeechLang) : null;
  }

  async function stop(): Promise<void> {
    const rec = recorder;
    if (!rec) return;
    store.set({ micBusy: true });
    if (timer !== null) clearInterval(timer);
    timer = null;
    const session = live;
    const startedAt = startedAtIso;
    live = null;
    if (session) await session.ready;
    const liveResult = session?.engine ? session.engine.stop() : null;
    let result: RecordingResult;
    try {
      result = await rec.stop();
    } catch (err) {
      recorder = null;
      session?.engine?.dispose();
      store.set({ recording: false, micBusy: false, level: 0 });
      announce(`The recording could not be saved: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    recorder = null;
    store.set({ recording: false, level: 0 });

    const clip = buildClip(store, {
      pcm16k: result.pcm16k,
      stats: result.stats,
      capture: result.applied,
      models,
      ...scriptInput(scripted),
    });
    const usedScript = scripted !== null;
    scripted = null;
    const key = runKey(clip.id, "web-speech");
    if (session) {
      store.set((st) => ({
        runs: { ...st.runs, [key]: { clipId: clip.id, variant: "web-speech", status: "running", interimText: st.liveText } },
      }));
    }
    try {
      await deps.saveClip(clip);
    } catch (err) {
      session?.engine?.dispose();
      store.set((st) => {
        const runs = { ...st.runs };
        delete runs[key];
        return { runs, micBusy: false, liveText: "" };
      });
      announce(`The clip could not be stored: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    store.set({ micBusy: false });
    if (usedScript && deps.nextScriptSentence) {
      const next = deps.nextScriptSentence();
      store.set((st) => ({ script: { ...st.script, sentence: next } }));
    }
    const warnings = [clip.stats.tooQuiet ? "it may be too quiet" : null, clip.stats.clipped ? "it is clipped" : null].filter(
      Boolean,
    );
    announce(`Clip ${clip.index} saved${warnings.length ? `; ${warnings.join(" and ")}` : ""}.`);

    if (!session) return;
    let ws: WebSpeechResult | null = null;
    try {
      ws = liveResult ? await liveResult : null;
    } finally {
      session.engine?.dispose();
    }
    const entry = liveEntry(clip, ws, session, startedAt);
    await deps.addEntry(entry);
    store.set((st) => ({
      // A new recording may already be showing its own live text.
      liveText: st.recording ? st.liveText : "",
      runs: {
        ...st.runs,
        [key]: { clipId: clip.id, variant: "web-speech", status: entry.error ? "error" : "done", interimText: "", entry },
      },
    }));
  }

  function liveEntry(clip: Clip, ws: WebSpeechResult | null, session: LiveSession, timestamp: string): LogEntry {
    // No result means start() failed (for example a microphone conflict on iOS).
    const error: LogEntry["error"] = ws
      ? ws.error
      : { kind: "unsupported", message: session.startError ?? "Web Speech did not start" };
    return buildEntry({
      sessionId: store.get().sessionId,
      clip,
      model: "web-speech",
      engine: "web-speech",
      backend: "n/a",
      backendDetail: {
        dtype: null,
        threads: null,
        crossOriginIsolated: globalThis.crossOriginIsolated === true,
        processing: ws?.processing ?? "unknown",
      },
      mode: "live-only",
      device: deps.device(),
      run: {
        batchId: null,
        order: null,
        clipIndex: null,
        warmup: false,
        concurrentRecording: false,
        timestamp,
      },
      events: session.events,
      finalText: ws?.finalText ?? "",
      timings: {
        firstTextMs: ws?.firstTextMs ?? null,
        processingMs: ws?.processingMs ?? null,
        generateMs: null,
        modelLoadMs: null,
        modelLoad: "none",
      },
      output: {
        interimCount: ws?.interimCount ?? 0,
        revisions: ws?.revisions ?? 0,
        confidence: ws?.confidence ?? null,
        suspectEmpty: false,
      },
      error,
      modelVersion: "browser",
    });
  }

  return {
    toggle() {
      const s = store.get();
      if (s.micBusy || (s.liveActive && !s.recording)) return;
      void (s.recording ? stop() : start());
    },
  };
}
