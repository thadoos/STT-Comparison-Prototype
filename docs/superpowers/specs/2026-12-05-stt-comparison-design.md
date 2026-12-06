# Speech-to-Text Comparison Prototype: Design

Date: 2026-12-05. Status: draft for approval.

## 1. Intent

This prototype supports a final-year project that makes an ALS/MND companion chatbot more accessible. The target users are people with ALS/MND (PALS), whose speech may become slurred, weak or slow. The project needs speech navigation (voice control of a web app), which requires speech to become text first. The original requirements are in `docs/requirements.md`.

The prototype compares speech-to-text engines on real devices with real speech, so the project can choose which engine(s) to use. It is a measurement tool: its value lies in fair, repeatable, well-logged comparisons, not in polish.

The sole tester is the author. There are no participants and no participant management.

## 2. Goals

- Record several utterances back to back, queue them, and see each selected engine's transcript and processing time for each.
- Compare engines fairly: local models run strictly one at a time.
- Run as a static site on a laptop, a recent Android phone and an iPhone (Safari).
- Keep each recording losslessly for the session so the tester can replay it.
- Log every run in a stable, structured schema that a later dataset runner can reuse.
- Keep every engine behind a common interface so engines can be added without UI changes.
- Let the tester explicitly download, inspect and delete cached models.

## 3. Non-goals

- Server-side code, user accounts, intent classification, chatbot features.
- Parallel execution of local models.
- Fine-tuning or training.
- Running as a Claude artifact (artifacts block the microphone and cross-origin requests).
- Engines other than Whisper and Web Speech in this version (see section 13).

## 4. Anti-goals

The prototype fails, even if it works, if:

- timings are distorted by contention (two local models, or a model download, running during a measured run);
- audio or transcripts leave the device, except through Web Speech cloud processing, which is marked in the log;
- an unsupported engine or an out-of-memory failure crashes the app or loses recorded clips;
- the log schema drifts so that results from different sessions cannot be compared.

## 5. Constraints

- Static site over HTTPS (microphone needs a secure context). `localhost` for development. Host: Netlify.
- Stack: Vite, TypeScript, no UI framework, npm. `@huggingface/transformers` for Whisper.
- All dependency and model versions pinned and recorded in every log entry.
- Accessibility: large touch targets, high contrast, visible focus, readable font sizes, no time limits. Recording is click to start, click to stop.
- Tone of project documents: concise and formal.

## 6. Approaches

| Approach | Trade-off | Decision |
| --- | --- | --- |
| **A. Vanilla TypeScript, single Whisper worker, engine interface** | Least weight and fewest moving parts. More hand-written DOM code. | **Chosen.** The UI has few element types, and one worker enforces one-model-at-a-time structurally. |
| B. UI framework (React or Preact) | Easier UI composition. Adds bundle weight and a dependency for little gain. | Rejected. |
| C. One worker per model | Simpler model switching. Allows accidental overlap and multiplies memory on phones. | Rejected. |

## 7. Engines and models

### 7.1 Model catalogue

| Label | Expected Transformers.js ID | Notes |
| --- | --- | --- |
| Whisper tiny.en | `onnx-community/whisper-tiny.en` | |
| Whisper base.en | `onnx-community/whisper-base.en` | |
| Whisper small.en | `onnx-community/whisper-small.en` | |
| Whisper medium.en | `onnx-community/whisper-medium.en` (verify; may need an alternative repo) | Likely to fail on phones. |
| Whisper large-v3-turbo | `onnx-community/whisper-large-v3-turbo` | Multilingual. Force `language: "en"`, `task: "transcribe"`. Likely desktop WebGPU only. |
| Distil-Whisper small.en | `onnx-community/distil-small.en` | Same Whisper pipeline and file layout. |
| Distil-Whisper large-v3.5 | `onnx-community/distil-large-v3.5-ONNX` | Multilingual vocabulary. Force `language: "en"`, `task: "transcribe"`. Desktop WebGPU class. |
| Moonshine tiny | `onnx-community/moonshine-tiny-ONNX` | English only. No chunking: clips over 30 s are rejected as `unsupported`. |
| Moonshine base | `onnx-community/moonshine-base-ONNX` | As Moonshine tiny. |
| Web Speech API | n/a | Live only. |

The builder verifies each ID and chooses the precision (`dtype`) per backend from current Transformers.js guidance (for example fp16/fp32 encoder with q4 decoder on WebGPU, q8 on WASM). The catalogue is a single typed data file; the chosen `dtype` per backend is recorded in the log.

Use the latest stable `@huggingface/transformers` (v4 if stable at build time), pinned exactly.

### 7.2 Engine interface

Every engine implements this interface. The UI and queue runner depend only on it.

```ts
interface SttEngine {
  id: string;                       // e.g. "local", "web-speech"
  label: string;
  mode: "replay" | "live-only";     // replay engines accept saved audio
  init(opts?: object): Promise<void>;          // load model, check support
  transcribe?(audio: Float32Array, opts?: object): Promise<unknown>;  // replay engines; resolves with the result
  start?(): Promise<void>;                     // live-only engines
  stop(): Promise<unknown>;          // live-only engines resolve with their gathered result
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

Local models are organised by **model family** (`src/models/families.ts`). A family says how its models pick a `dtype` per backend, which files they need, how they are run (generate options, chunking, an optional clip-length limit) and how partial text is streamed (`whisper` or plain text streamer). Families: `whisper`, `distil-whisper`, `moonshine`. One local engine and one worker serve every family; each catalogue entry names its family, and `ModelId` is derived from the catalogue. Adding a local model that transformers.js can already load is a catalogue entry (and a family, if it decodes differently). Web Speech stays its own engine, built in `src/ui/recording.ts`. See `2026-12-06-model-families-design.md`.

### 7.3 Local model adapter (all families)

- Runs in one dedicated web worker. The main thread never runs inference.
- Backend check is explicit: request a WebGPU adapter (`navigator.gpu?.requestAdapter()`). The result (and the reason when WebGPU is absent) only says which backends the device offers; WASM is always available. The Info panel shows it as "Available backends".
- There is no global backend setting. A run target is a **variant**: a local model on one backend, keyed `<model>@<backend>` (for example `whisper-tiny.en@wasm`); Web Speech is the single target `web-speech`. Variants are used for selection, scheduling and result grouping. WASM and WebGPU use different model files (different `dtype`), so each variant is downloaded, cached and deleted on its own. Loading a variant runs on the backend it names; WebGPU never falls back to WASM: if it is unavailable, the load fails with an `unsupported` error. The same model on the other backend is a different variant and is loaded again.
- WASM thread count: log `crossOriginIsolated` and the thread count actually configured.
- Only one variant is loaded at a time. Loading a different variant first disposes the current one.
- Interim text: use the Transformers.js streamer callback to emit `interim` events as tokens decode. `firstTextMs` is the time to the first decoded token. If streaming proves unreliable, fall back to final text only and set `firstTextMs` equal to `processingMs`.
- Model load time is measured separately from transcription and marked `cold` (downloaded during this load) or `cached`.
- Warm-up: each time a model is loaded, run one discarded transcription on 1 s of silence before its first measured run. Log it as an entry with `run.warmup: true`.
- Unload after batch: a setting (default off). When on, the model is disposed at the end of each batch (section 11) rather than kept until a different model is needed.
- Timeout: a run is aborted after `max(60 s, 30 × audio duration)` (setting). On timeout or worker crash the worker is terminated and recreated.
- Out-of-memory: classify worker `error` events, WebGPU device loss and allocation errors as `oom` where identifiable, and show a readable message.

### 7.4 Web Speech adapter

- Uses `SpeechRecognition` or `webkitSpeechRecognition`, `interimResults = true`, `continuous = true`, `lang = "en-GB"` (setting).
- Runs live during recording, started and stopped with the recorder. It cannot replay a saved clip, so re-running a clip skips it. Logged as `mode: "live-only"`.
- Feature-detected. Where absent (Firefox), its row shows "Not supported" and it cannot be selected.
- Records on-device versus cloud where the browser exposes it (for example `processLocally` or an availability API). Otherwise logs `"unknown"`. The builder verifies what current browsers expose.
- Logs interim count and revisions (an interim that changes earlier text counts as a revision) and confidence where provided.
- Risk: on iOS Safari, `getUserMedia` and `SpeechRecognition` together may conflict over the audio session. The builder tests this early (build step 5). If they conflict, Web Speech is disabled on that browser with a clear message, and the conflict is noted in the log as `unsupported`.

## 8. Recording and audio

- Capture with `getUserMedia` and an AudioWorklet. Do not use `MediaRecorder`.
- The AudioContext runs at the device's native rate (forcing 16 kHz fails in some browsers). After stop, resample to 16 kHz mono using `OfflineAudioContext`. Log the native rate.
- Peak and clipping are measured on the native-rate signal. Flag `clipped` when the peak reaches 0.99 or more; flag `tooQuiet` when the RMS level is below a threshold chosen by the builder (around -40 dBFS).
- While recording: elapsed time and a live level meter.
- Capture constraints (echo cancellation, noise suppression, auto gain control) are each set in the settings panel to "browser default", "on" or "off". Default: browser default. The values actually applied (`track.getSettings()`) are logged.
- Clips are stored as 16-bit PCM WAV at 16 kHz in IndexedDB, with metadata.

## 9. Clip storage and session

- A session starts on page load and has an ID.
- Clips live in IndexedDB so that a tab crash (likely with large models on phones) does not lose them.
- On load, if clips from an earlier session exist, the app offers "Restore" or "Clear". This is the meaning of "cleared when the session ends".
- "Clear all" deletes all clips and logs after confirmation.
- Before each local run, the runner writes an "in progress" marker. If the page reloads with a marker present, that run is logged as `error: "crash"` (most likely out of memory).

## 10. Model manager

- One panel lists every Whisper model with two separate variant rows, WebGPU and WASM. Each row shows its own state: not downloaded (approximate size for that backend; on WebGPU the medium and turbo size follows shader-f16 support), downloading (percentage), or downloaded (size on disk).
- Each variant row has its own **Download** (after a confirmation with the size) and **Delete**; there is also **Delete all models**. Where WebGPU is unavailable the WebGPU rows show the reason and cannot be downloaded (an already downloaded one can still be deleted). Web Speech needs no download. Downloads and deletions are unavailable while recording, while the queue or Live runs, and while another download or deletion is in progress.
- Models are cached by Transformers.js in the Cache API. Deleting a variant removes the files its `dtype` needs, except files the other backend's variant of the same model also needs while that one stays downloaded (shared config and tokenizer files).
- The panel shows storage used and available (`navigator.storage.estimate()`) and whether storage is persistent. The app calls `navigator.storage.persist()` on first download.
- Downloads happen only from this panel. The Record and Live pages offer only downloaded variants (on an available backend) plus Web Speech where supported, and point to this panel when no Whisper variant is downloaded. A queued variant whose files were deleted after recording is not downloaded: each of its runs is logged with error `other`, message "Not downloaded", and like the older "Download declined" entries it is not counted as a run of the model.
- Note shown in the panel: each origin (localhost, tunnel, Netlify) has its own cache.

## 11. Queue and runs

- Each clip enters the queue when recording stops, with status `queued`, `running`, `done` or `error`.
- Order is variant by variant (chosen to minimise reloads). A **batch** takes every clip currently waiting, loads one selected variant, runs it on those clips in recorded order, then moves to the next selected variant. Only one variant is loaded at a time.
- The variant order is shuffled for each batch, so thermal throttling does not always penalise the same one. Each entry logs `run.batchId`, `run.order` (the variant's position within the batch) and `run.clipIndex` (the clip's position within the batch).
- Clips recorded while a batch runs wait for the next batch.
- A clip's result rows fill in as each model reaches it; rows not yet run show `queued`.
- If the first variant of a new batch is the one already loaded, it is not reloaded (the same model loaded on the other backend does not count).
- Recording can continue while the queue runs. Runs that overlap a recording are logged with `run.concurrentRecording: true`, so they can be filtered out of timing analysis.
- Per-clip actions: play, edit reference text, set tags, delete, re-run (local models only).
- Model selection (a set of variants, nothing selected by default) can change between recordings. It applies to clips recorded after the change. Re-run queues the clip for the next batch with the current selection. A selected variant that is deleted drops out of the selection.
- Stored data from before variants names bare models. On load, a bare id in the saved selection becomes the variant on the backend the device used before (WebGPU if available, else WASM), kept only if downloaded. A bare id in a stored clip becomes the variant its log entries ran on, else that same backend, whatever is downloaded, so earlier queues and results still show. Clips are converted in memory and saved in the new form with their next edit. Older Whisper entries with `backend: "n/a"` (runs that never loaded) are grouped with that same backend.

## 12. Metrics and accuracy

- One shared normaliser for all engines: lowercase, strip punctuation, collapse whitespace, convert digits to words (numbers up to the millions). The normaliser has a version, logged with each entry (`versions.normaliser`).
- Two WER variants, both case-insensitive. `accuracy.wer` ignores punctuation (all of it is stripped). `accuracy.werPunct` ("WER with punctuation") keeps the marks `. , ? ! ; :` as standalone tokens (adjacent identical marks collapse to one, so "..." is one token) so missing, extra or wrong marks count as errors; quotes, brackets, hyphens and dashes are still treated as spaces. `werPunct` is null exactly when `wer` is null. Normaliser version "1" has only the first variant; "2" adds the second without changing the first. Entries stored under "1" lack `werPunct`; it is computed from `referenceText` and `finalText` where displayed, aggregated or exported, and storage is not rewritten.
- Word error rate computed by word-level Levenshtein alignment, giving substitution, deletion and insertion counts. Character error rate computed the same way at character level. Exact match on normalised text.
- All accuracy values recompute when the reference text is edited.
- Flags: empty or very short output (fewer than 2 characters after normalisation) is flagged as a possible failure.
- Real-time factor = processing time / audio duration.
- Timing definitions:
  - Whisper: `processingMs` runs from posting the clip to the worker until the final text arrives on the main thread. `timings.generateMs` (measured inside the worker) covers inference only. `firstTextMs` is the first streamed token. `tMs = 0` is the post to the worker.
  - Web Speech: `tMs = 0` is recording start. `firstTextMs` is the first interim result. `processingMs` runs from stop until the last final result. `rtf` is `null`.
  - Model load and warm-up are never included in `processingMs`.
- Summary panel: per variant (model and backend, with the backend shown), filterable by condition tag. Median WER and WER with punctuation, median processing time, median RTF, failure rate. Warm-up and concurrent-recording runs are excluded from the summary. Web Speech is reported separately (median first text and median finalisation latency) and excluded from RTF medians.

## 13. Logging and export

### 13.1 Log schema

One entry per clip per engine run. The schema from the requirements (`docs/requirements.md`, section 8) is kept unchanged. Added fields: `schemaVersion`, `backendDetail`, `device.platform`, `device.gpuAdapter`, `device.storagePersisted`, `capture.nativeSampleRate`, `audio.tooQuiet`, `run.batchId`, `run.clipIndex`, `run.concurrentRecording`, `timings.generateMs`, `timings.modelLoad`, `output`, `accuracy.cer`, `accuracy.exactMatch`, `accuracy.werPunct`, `versions.onnxruntime`, `versions.normaliser`. `versions.app` identifies the build as `<package version>+<commit>` (Netlify `COMMIT_REF`, else the local git commit with `-dirty` for uncommitted changes, else `unknown`). No field may change meaning once data is collected; changes increment `schemaVersion`. Purely additive fields do not: `accuracy.werPunct` was added with normaliser version "2" while `schemaVersion` stays 1, and readers treat it as absent on older entries.

```json
{
  "schemaVersion": 1,
  "sessionId": "...",
  "clipId": "...",
  "source": "own",
  "tags": { "condition": "simulated-moderate", "type": "command", "note": "" },
  "engine": "local",
  "family": "whisper",
  "model": "whisper-base.en",
  "backend": "webgpu | wasm | n/a",
  "backendDetail": { "dtype": { "encoder_model": "fp32", "decoder_model_merged": "q4" }, "threads": null, "crossOriginIsolated": true, "processing": null },
  "mode": "replay | live-only",
  "device": { "userAgent": "...", "platform": "...", "memoryGb": 8, "cores": 8, "webgpu": true, "gpuAdapter": "...", "storagePersisted": true },
  "capture": { "echoCancellation": true, "noiseSuppression": true, "autoGainControl": true, "sampleRate": 16000, "nativeSampleRate": 48000 },
  "audio": { "durationMs": 0, "peak": 0, "clipped": false, "tooQuiet": false, "file": "clip-001-0f3c9a2b.wav" },
  "run": { "batchId": "...", "order": 1, "clipIndex": 1, "warmup": false, "concurrentRecording": false, "timestamp": "..." },
  "referenceText": "optional",
  "events": [{ "type": "interim|final|error|status", "tMs": 0, "text": "..." }],
  "finalText": "...",
  "timings": { "firstTextMs": 0, "processingMs": 0, "generateMs": 0, "rtf": 0, "modelLoadMs": 0, "modelLoad": "cold | cached | none" },
  "output": { "interimCount": 0, "revisions": 0, "confidence": null, "suspectEmpty": false },
  "accuracy": { "wer": null, "werPunct": null, "subs": null, "dels": null, "ins": null, "cer": null, "exactMatch": null },
  "error": null,
  "versions": { "app": "0.1.0+a1b2c3d", "transformers": "4.3.2", "onnxruntime": "...", "model": "...", "normaliser": "..." }
}
```

`backend` is the backend of the run's variant; for Whisper entries it is now always `webgpu` or `wasm`, also for runs that never loaded a model (not downloaded, load failed), whose `backendDetail.dtype` is `null`. Older such entries have `n/a`. `backendDetail.backendPreference` recorded the former global backend setting (`auto`, `webgpu` or `wasm`) on entries made while it existed; new entries leave it out, since each run names its backend through its variant. It stays in the schema as optional and as a CSV column right after `backend` (empty for new entries), so the export shape and `schemaVersion` 1 are unchanged. The in-progress marker also carries the variant key; older markers without it are still recovered from their model and backend. `backendDetail.dtype` maps each model file to its precision (`null` for Web Speech). `backendDetail.threads` is the configured WASM thread count (`null` on WebGPU and for Web Speech). `backendDetail.processing` is `null` for Whisper and `on-device`, `cloud` or `unknown` for Web Speech. Warm-up entries describe the 1 s of silence (`audio.file` is empty) and have an empty `referenceText`, so their accuracy is `null`.

`error` is `null` or one of `crash`, `oom`, `timeout`, `unsupported`, `other`, with a message.

Tags are fixed lists, enforced in the UI and validated: `condition` is one of `normal`, `simulated-mild`, `simulated-moderate`, `simulated-severe`, `noisy`; `type` is one of `command`, `sentence`, `free-speech`; `note` is free text.

### 13.2 Export

- Explicit, behind a short consent notice stating what is exported and that nothing is uploaded.
- Formats: JSON (array of entries), CSV (flattened, one row per entry), WAV (all clips), or one ZIP with all three (via a small zip library such as `fflate`).
- Each clip's WAV file is named `clip-NNN-<first 8 characters of clipId>.wav` (NNN is the clip index), so names stay unique across sessions. `audio.file` holds this name, and the ZIP stores the file at `audio/<audio.file>`.

## 14. UI

The look follows the voice mode of AI chat apps: calm, uncluttered, large text, a large central microphone button.

```
+--------------------------------------------------+
| STT Comparison        [Models] [Settings] [Info] |
|                                                  |
| Models: [x] tiny.en [x] base.en [ ] small.en ... |
|                                                  |
|                    ( MIC )                       |
|               ▁▃▅▇▅▃▁   00:04                    |
|                                                  |
| Clip 3  ▶  "turn on the lights"  [tags] [⋯]      |
|  base.en   WebGPU  "turn on the light"  412 ms ✓ |
|  tiny.en   WebGPU  "turn of the lights" 188 ms ✓ |
|  Web Speech  cloud "turn on the lights"  live  ✓ |
| Clip 2  ▶  ...                     queued        |
+--------------------------------------------------+
```

- Each clip shows one result row per variant: model name and backend, transcript (interim while running), status, processing time, WER and WER with punctuation when reference text exists.
- Panels: model manager (per-variant downloads), settings (capture constraints, unload after run, timeout multiplier, Web Speech language; no backend setting), device information (including available backends), summary.
- The Compare matrix has one column per variant, so the same model on WebGPU and WASM appears as two columns with their own totals.
- Phone widths: rows stack vertically.
- Accessibility: WCAG AA contrast, minimum 44 px targets, visible focus, status changes announced via `aria-live`, no time-limited interactions.

## 15. Device information

Shown on screen and logged: user agent (and `userAgentData` where available), platform, `deviceMemory`, `hardwareConcurrency`, WebGPU availability and adapter info, cross-origin isolation, storage estimate and persistence.

## 16. Hosting

- Netlify. `netlify.toml` sets `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` for WASM multi-threading. The builder confirms Hugging Face model downloads still work under these headers. If they do not, remove both headers for all browsers (single-threaded WASM everywhere) rather than isolating per browser, so timings stay comparable across devices. The thread count is logged either way.
- The Vite dev server sets the same headers.
- Phone testing during development: a tunnel (Cloudflare Tunnel or ngrok) or Netlify deploy previews.
- Offline use: production builds register a service worker (`sw.js`, generated at build time) that precaches the app files (page, scripts, styles, worklet, worker and the self-hosted ONNX Runtime files) and serves them cache-first. It handles same-origin GET requests only; model files stay in the Transformers.js cache, which the service worker never reads or deletes.

## 17. Project structure (proposed)

```
src/
  main.ts
  ui/          components (mic button, level meter, model selector, clip list, result rows, panels)
  audio/       recorder, worklet, resample, wav
  store/       IndexedDB clip and log store, settings (localStorage)
  engines/     types, local/ (adapter, worker), web-speech/
  models/      catalogue, families (registry), variants, cache manager
  queue/       queue runner
  metrics/     normaliser, wer/cer, summaries
  log/         schema types, export
  device/      device info
netlify.toml
```

## 18. Testing

- Vitest unit tests for pure logic: normaliser, WER/CER, WAV encoding, resampling, queue ordering, CSV flattening, schema conformance.
- Manual device testing against the acceptance criteria on a desktop browser, Android Chrome and iOS Safari.

## 19. Build order

1. Scaffold; AudioWorklet recording; level meter; resample; save and play WAV clips in IndexedDB.
2. Clip queue UI, reference text, tags.
3. Model catalogue and model manager (download, progress, delete, storage).
4. Whisper adapter in a worker: backend check, load, warm-up, transcribe a saved clip.
5. Model-by-model batch queue runner and result rows with timings. Test iOS `getUserMedia` + Web Speech coexistence early here.
6. Web Speech adapter running live during recording.
7. Metrics, normaliser, WER/CER, summary; JSON, CSV, WAV and ZIP export.
8. Device information, settings panel, error handling (timeout, OOM, crash recovery), mobile layout, accessibility pass.
9. Netlify deploy over HTTPS; test on real devices.

## 20. Acceptance criteria

- Several clips can be recorded and queued. Each is processed by each selected local model one at a time, and each row shows transcript and processing time.
- Every clip can be played back. Reference text can be added later, updating WER.
- Audio is saved losslessly. Exported WAV plays correctly.
- Whisper falls back to WASM when WebGPU is unavailable, and the log records which backend ran.
- Models can be downloaded, inspected and deleted from the model manager.
- Works over HTTPS on a desktop browser, an Android phone and iOS Safari. Unsupported engines and out-of-memory failures show a clear message and do not lose clips.
- Exported JSON matches the schema in section 13.1.
- No network request carries audio or transcripts off the device, except Web Speech cloud processing, which is marked in the log. Other traffic is limited to loading the app and downloading model files.

## 21. Later extensions (design for, do not build)

- More local engines behind the same interface: Parakeet, Qwen3-ASR-0.6B (no browser build found as of December 2026), sherpa-onnx streaming models.
- Live chunked Whisper with voice-activity detection.
- Simulated live replay of saved clips as paced chunks.
- Server streaming engines (Deepgram, AssemblyAI) via a small backend issuing short-lived tokens.
- A batch dataset runner reading a manifest and writing the same log schema (`source` distinguishes own recordings from datasets).

## 22. Left to the builder

- Exact model IDs and `dtype` per backend.
- Quiet-level threshold.
- How current browsers expose Web Speech on-device versus cloud processing.
- Choice of IndexedDB wrapper and zip library.
- Visual details within the constraints of section 14.
