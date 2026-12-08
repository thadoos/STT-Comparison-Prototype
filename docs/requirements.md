# Speech-to-Text Comparison Prototype: Requirements and Design

## 1. Context

- **Project:** a final-year project making an ALS/MND companion chatbot more accessible. The target users are people with ALS/MND (PALS), whose speech may become slurred, weak or slow as the condition progresses.
- **Feature this serves:** speech navigation, meaning voice control of a web app. Speech must first become text before any command is interpreted. Intent classification is out of scope here.
- **Purpose of this prototype:** compare speech-to-text options on real devices with real speech. It informs which engine(s) the project uses.
- **Current scope:** two kinds of engine.
  1. **Local Whisper in the browser** (Transformers.js, WebGPU with WASM fallback), in several model sizes.
  2. **Web Speech API** (the browser's built-in recogniser) as a zero-setup baseline.
- **Later (not now):** server streaming services (Deepgram, AssemblyAI, others), more local models (Moonshine, Parakeet, Qwen3-ASR-0.6B), and an automated dataset test runner. The design must make adding these easy.
- **Tester:** the author, alone, for now. No participants. Possibly PALS much later, under ethics approval. Do not build any participant management.
- **Tone of the project docs:** concise and formal.

## 2. Goals

- Record several utterances, queue them, and see each selected model's text and processing time for each one.
- Compare models fairly: models run **one at a time**, never in parallel, so they do not slow each other down.
- Run on a static site on several devices (laptop, recent phone, low-end phone, iOS Safari).
- Keep each recording temporarily so the tester can play back what they were trying to say.
- Log every run in a structured format so results can be compared and later replayed against other engines.
- Keep each engine behind a common interface.

## 3. Non-goals

- Server-side code, user accounts, intent classification, or any chatbot features.
- Parallel multi-model execution (rejected: contention distorts timings and risks out-of-memory on phones).
- Fine-tuning or training models.
- Being a Claude artifact. Artifacts block the microphone and requests to other hosts, so this must be a normal static site.

## 4. UI

- **Look and feel:** resembles the speech or voice mode of AI chat apps. A large central microphone button, a live level or waveform indicator while recording, a calm uncluttered layout, large text.
- **Model selector:** multi-select list of available models (Whisper tiny, base, small; Web Speech API). Selection can change between recordings.
- **Result rows:** the screen divides into one row per selected model. Each row shows:
  - model name and backend (WebGPU, WASM, or n/a),
  - the transcript as it appears (interim text where the engine provides it),
  - the processing time once complete (and a status: queued, running, done, error).
- **Queue:** the tester can record several clips back to back. Each clip appears in a queue list with its status. Clips are processed in order, each through every selected model, one model at a time.
- **Per-clip actions:** play back the audio, enter or edit the reference text (before or after recording), set tags, delete, re-run.
- **Accessibility:** large touch targets, high contrast, visible focus, readable font sizes, no time-limited interactions. Recording is **click to start, click to stop**, not press-and-hold.
- **Responsive:** rows stack at phone widths.

## 5. Functional requirements

**FR1. Recording**
- Capture the microphone using an AudioWorklet and keep raw 16 kHz mono PCM in memory. Do **not** use `MediaRecorder`, because its compressed output (Opus) degrades audio and can change recognition results.
- Show a recording indicator, elapsed time and input level. Flag clips that are too quiet or clipped.
- Capture constraints (echo cancellation, noise suppression, auto gain) are **configurable in a settings panel** and logged with every recording. Defaults: browser defaults. Noise suppression can clip weak speech, so the tester must be able to turn it off.

**FR2. Temporary audio storage**
- Each recording is kept as lossless WAV in memory or IndexedDB for the session.
- Playback is available for every clip. Audio is cleared on request (a "clear all" button) or when the session ends.
- Export of audio as WAV and of the log is explicit, with a short consent notice. Nothing is uploaded anywhere.
- The JSON export (clips without audio, plus the log) can be imported on another site. Import merges and never overwrites.

**FR3. Engines**
- **Local Whisper:**
  - Run in a web worker so the interface never freezes.
  - Backend selection: use WebGPU if available, otherwise WASM. Write the capability check explicitly, as there is no automatic fallback.
  - Models: tiny, base, small (verify current Transformers.js model IDs, e.g. `onnx-community/whisper-*`). English-only variants are acceptable first.
  - Show download progress on first load, and cache the model so later visits don't re-download.
  - Transcribe a saved clip after recording (push-to-talk style). Live chunked transcription is a later extension.
  - Only one model is loaded and running at a time. Optionally unload a model after its run on low-memory devices (setting).
- **Web Speech API:**
  - Use `SpeechRecognition` / `webkitSpeechRecognition` with interim results on.
  - It listens through its own microphone access and cannot replay a saved clip, so it runs **live during recording**, alongside the capture. Mark it as "live only" in the log.
  - It runs in the cloud in many browsers. It barely competes with local models for compute.
  - Feature-detect and show "not supported" cleanly where unavailable (Firefox generally lacks it; verify). Record whether it ran on-device or in the cloud where the browser reveals this.

**FR4. Sequential processing**
- Queue order: clips in recorded order, and for each clip the selected local models one at a time.
- Randomise or rotate model order across runs, and log the run order, so thermal throttling does not always penalise the same model.
- Do a discarded warm-up run per model before the first measured run, and log model load time separately from transcription time.

**FR5. Reference text and accuracy**
- A text box per clip for what the tester intended to say. It can be filled in after listening back.
- Compute word error rate per engine when reference text exists, and recompute when it is edited.
- Use one shared normaliser (lowercase, strip punctuation, normalise numbers) so all engines are scored identically.

**FR6. Tags**
- Per clip: condition (normal, simulated mild, simulated moderate, simulated severe, noisy), type (command phrase, sentence, free speech), and a free-text note.

**FR7. Device information**
- Record user agent, platform, device memory and CPU core counts where exposed, whether WebGPU is available, and which backend ran. Show these on screen too.

## 6. Metrics

Recorded per clip and engine.

| Group | Metric | Notes |
| --- | --- | --- |
| Accuracy (needs reference text) | Word error rate | With substitution, deletion and insertion counts. |
| | Exact match | For short command-style phrases. |
| | Character error rate | Optional, useful for short clips. |
| Speed | Processing time | Start of transcription to final text. |
| | Real-time factor | Processing time divided by audio duration. |
| | Model load time | Separate. Mark cold vs cached. |
| | Time to first text | For Web Speech: recording start to first interim. For batch models: equals processing time. |
| Output behaviour | Interim count and revisions | Web Speech only. |
| | Confidence score | Only where the engine provides one. |
| | Empty or very short output | Flagged as a possible failure. |
| Reliability | Errors | Crash, out of memory, timeout, unsupported. |
| Audio | Duration, sample rate | |
| | Input level and clipping | |
| | Capture settings | Echo cancellation, noise suppression, gain. |
| Run conditions | Engine, model, version | |
| | Backend | WebGPU or WASM. |
| | Device and browser | |
| | Run order and warm-up flag | |
| | Timestamp | |

Summaries (per model, by condition tag): median word error rate, median processing time and real-time factor, failure rate.

## 7. Non-functional requirements

- **Hosting:** a static site served over HTTPS (the microphone needs a secure context). `localhost` for development. For phone testing: a tunnel (Cloudflare Tunnel, ngrok) or a free static host (Netlify, Cloudflare Pages, Vercel, GitHub Pages). No domain is required.
- **WASM performance:** WASM multi-threading needs cross-origin isolation, which requires specific HTTP response headers. Prefer a host that allows custom headers (Netlify, Cloudflare Pages). On a host that does not, the runtime falls back to one thread, so log the thread count or note it.
- **Stack:** Vite and TypeScript, minimal or no UI framework. `@huggingface/transformers` for Whisper. No signup or API key is needed for the local models. Weights download from Hugging Face on first use and are cached in the browser.
- **Mobile:** works at phone widths. Low-end phones should handle tiny and base models. Handle out-of-memory failures with a readable message.
- **Offline:** after first load and model caching, local Whisper works without a connection. Web Speech may need one.
- **Repeatability:** pin dependency and model versions, and record them in each log entry.

## 8. Architecture

```
UI -> recorder (AudioWorklet) -> clip store (WAV, session only)
                                     |
                                queue runner (sequential)
                                     |-> adapter: WhisperLocal (web worker)
                                     |-> adapter: other local engines (later)
                                     v
UI <- results rows <- event log -> metrics -> export

Web Speech adapter: runs live during recording (cannot replay clips)
```

**Adapter interface** (every engine implements this, so new engines can be added without touching the UI):

```ts
interface SttEngine {
  id: string;                       // e.g. "whisper-local", "web-speech"
  label: string;
  mode: "replay" | "live-only";     // replay engines accept saved audio
  init(opts?: object): Promise<void>;          // load model, check support
  transcribe?(audio: Float32Array): Promise<void>;  // replay engines
  start?(): Promise<void>;                     // live-only engines
  stop(): Promise<void>;
  on(event: "interim" | "final" | "error" | "status",
     cb: (e: SttEvent) => void): void;
  dispose(): void;
}

interface SttEvent {
  type: "interim" | "final" | "error" | "status";
  text?: string;
  tMs: number;        // ms since the run started (performance.now based)
  meta?: object;
}
```

**Event log entry** (one per clip per engine; keep this schema stable because a later dataset runner will reuse it):

```json
{
  "sessionId": "...",
  "clipId": "...",
  "source": "own",
  "tags": { "condition": "simulated-moderate", "type": "command", "note": "" },
  "engine": "whisper-local",
  "model": "whisper-base.en",
  "backend": "webgpu | wasm | n/a",
  "mode": "replay | live-only",
  "device": { "userAgent": "...", "memoryGb": 8, "cores": 8, "webgpu": true },
  "capture": { "echoCancellation": true, "noiseSuppression": true, "autoGainControl": true, "sampleRate": 16000 },
  "audio": { "durationMs": 0, "peak": 0, "clipped": false, "file": "clip-001.wav" },
  "run": { "order": 1, "warmup": false, "timestamp": "..." },
  "referenceText": "optional",
  "events": [{ "type": "interim|final|error|status", "tMs": 0, "text": "..." }],
  "finalText": "...",
  "timings": { "firstTextMs": 0, "processingMs": 0, "rtf": 0, "modelLoadMs": 0 },
  "accuracy": { "wer": null, "subs": null, "dels": null, "ins": null },
  "error": null,
  "versions": { "app": "...", "transformers": "...", "model": "..." }
}
```

## 9. Build order

1. Scaffold the project; record audio with an AudioWorklet; level meter; save and play back lossless clips.
2. Clip queue UI and per-clip reference text and tags.
3. Whisper adapter in a worker: model load with progress, backend check, transcription of a saved clip.
4. Sequential queue runner and the result rows with processing time.
5. Web Speech adapter running live during recording, shown in its own row.
6. Metrics, word error rate with shared normaliser, JSON, CSV and WAV export.
7. Device information, settings panel (capture constraints, unload-after-run), error handling, mobile layout, accessibility pass.
8. Deploy to a static host over HTTPS and test on real devices.

## 10. Later extensions (design for, don't build)

- Live (chunked) Whisper using voice-activity detection to show text while speaking.
- Simulated live replay: feed a saved clip as paced chunks, one model at a time, so rows animate without contention.
- More local engines (Moonshine, Parakeet, Qwen3-ASR-0.6B quantised) behind the same adapter.
- Server streaming engines via a small backend that issues short-lived tokens. Keys must never be in the page.
- A batch dataset runner that reads a manifest and writes the same log schema.

## 11. Acceptance criteria

- Several clips can be recorded and queued. Each is processed by each selected model one at a time, and each row shows its transcript and processing time.
- Every clip can be played back, and reference text can be added after the fact, updating word error rate.
- Audio is saved losslessly. Exported WAV plays back correctly.
- Whisper falls back to WASM when WebGPU is unavailable, and the log says which backend ran.
- Works over HTTPS on at least: a desktop browser, one Android phone and iOS Safari. Unsupported engines fail with a clear message, not a crash.
- Exported JSON matches the schema above.
- No network requests carry audio or transcripts off the device (Web Speech cloud processing excepted, which is marked in the log). The only other traffic is loading the app and downloading model files.

## 12. Open questions (check during the build)

- Exact Transformers.js model IDs and recommended settings for Whisper tiny, base and small at the time of building.
- Whether Web Speech `processLocally` is available in the target browsers, how to detect on-device versus cloud, and whether it can accept a `MediaStreamTrack` (which would allow a shared input).
- Whether the chosen static host supports the headers needed for WASM multi-threading.
- Memory limits on low-end phones for the base and small models.
