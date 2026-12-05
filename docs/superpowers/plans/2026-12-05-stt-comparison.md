# STT Comparison Prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A static web app that records speech clips and compares local Whisper models (one at a time) and the Web Speech API on transcript, timing and accuracy, with structured logs and export.

**Architecture:** Vanilla TypeScript UI over a small observable store. Audio captured by an AudioWorklet, stored as 16 kHz WAV in IndexedDB. Engines implement a shared `SttEngine` interface; Whisper runs in one dedicated worker; a model-by-model batch queue runner drives replay engines; Web Speech runs live during recording. Pure logic (WAV, metrics, normaliser, queue ordering, schema, CSV) is unit-tested with Vitest.

**Tech Stack:** Node 22, npm, Vite 8.4.1, TypeScript 7.0.2, Vitest 5.1.2, `@huggingface/transformers` 4.3.2, `idb` 8.0.4, `fflate` 0.8.3, `fake-indexeddb` (dev, latest).

**Spec:** `docs/superpowers/specs/2026-12-05-stt-comparison-design.md` (original requirements: `docs/requirements.md`). Implementers read the spec section named in their task.

## Global Constraints

- All dependency versions pinned exactly in `package.json` (no `^` or `~`).
- No UI framework. No `MediaRecorder`. No network requests other than loading the app and downloading model files (Web Speech excepted).
- Local models run strictly one at a time; one Whisper worker; only one model loaded at a time.
- Log schema exactly as spec section 13.1; `schemaVersion: 1`.
- Tags: `condition` in `normal | simulated-mild | simulated-moderate | simulated-severe | noisy`; `type` in `command | sentence | free-speech`; `note` free text.
- Accessibility: WCAG AA contrast, targets at least 44 px, visible focus, `aria-live` status updates, no time limits; recording is click to start, click to stop.
- Copy and docs: concise, formal. Never use the em dash character.
- Commit after each task. Commit messages use conventional prefixes and never add a co-author line.

## Model catalogue (pinned)

| `ModelId` | Repo | Revision | Language options |
| --- | --- | --- | --- |
| `whisper-tiny.en` | `onnx-community/whisper-tiny.en` | `794207fec2761281fe63a23a94b7e9f53a4efbc1` | none |
| `whisper-base.en` | `onnx-community/whisper-base.en` | `51eefc0af78b103839eda9e7e4f4186acc6517fe` | none |
| `whisper-small.en` | `onnx-community/whisper-small.en` | `482fb8ba081b6e906f92efe103622316b2a0cc69` | none |
| `whisper-medium.en` | `Xenova/whisper-medium.en` | `4fbcf6e6deb6b1af698e6925bfe00730bd4be715` | none |
| `whisper-large-v3-turbo` | `onnx-community/whisper-large-v3-turbo` | `360ebcde2559d60bb474678be3c1de9ef347d01a` | `language: "en", task: "transcribe"` |

Precision (`dtype`), chosen by `selectDtype(modelId, backend, hasShaderF16)`:

| Backend | tiny, base, small | medium, large-v3-turbo |
| --- | --- | --- |
| webgpu | `{ encoder_model: "fp32", decoder_model_merged: "q4" }` | `{ encoder_model: hasShaderF16 ? "fp16" : "q4", decoder_model_merged: "q4" }` |
| wasm | `{ encoder_model: "q8", decoder_model_merged: "q8" }` | same as left |

## Review Focus

1. Clip longer than 30 s (free speech): Whisper must transcribe all of it, not the first 30 s. Test `whisperGenerateOptions` in Task 7 sets `chunk_length_s: 30, stride_length_s: 5` when duration exceeds 30 s.
2. Reference text that is empty, whitespace only, or contains digits, punctuation and contractions: WER must be `null` for empty references (never `NaN` or `Infinity`) and "Turn on light 3!" must match "turn on light three". Tests in Task 3.
3. Tab crash during a run: on reload the interrupted run must appear as `error: { kind: "crash" }`, not vanish. Test in Task 4.
4. A batch reaches a model that is not cached and the tester declines the download: those runs become `error: { kind: "other", message: "Download declined" }` and the batch continues with the next model. Test in Task 8.
5. Recording while a batch runs: the new clip waits for the next batch, and runs that overlap a recording carry `run.concurrentRecording: true`. Test in Task 8.

---

### Task 1: Scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts` (or `test` block in `vite.config.ts`), `netlify.toml`, `index.html`, `src/main.ts`, `src/styles.css`, `src/version.ts`, `README.md`

**Interfaces:**
- Produces: `APP_VERSION: string` and `TRANSFORMERS_VERSION: string` from `src/version.ts` (injected via Vite `define` from `package.json`).

- [ ] **Step 1:** `npm init -y`, then install pinned: `npm i -E @huggingface/transformers@4.3.2 idb@8.0.4 fflate@0.8.3` and `npm i -E -D vite@8.4.1 typescript@7.0.2 vitest@5.1.2 fake-indexeddb`. If TypeScript 7 breaks `tsc --noEmit` with Vite types, fall back to the latest 5.x and note it in the README.
- [ ] **Step 2:** Scripts: `dev` (vite), `build` (`tsc --noEmit && vite build`), `preview`, `test` (`vitest run`), `typecheck`.
- [ ] **Step 3:** `vite.config.ts`: dev and preview servers send `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; `worker.format: "es"`; `define` for versions; `optimizeDeps.exclude: ["@huggingface/transformers"]`.
- [ ] **Step 4:** `netlify.toml`: build `npm run build`, publish `dist`, the same two headers on `/*`.
- [ ] **Step 5:** `index.html` with `<main id="app">`, `lang="en-GB"`, viewport meta. `src/main.ts` renders a heading. `src/styles.css`: CSS custom properties for a calm high-contrast palette, base font size 18 px, focus-visible outline 3 px.
- [ ] **Step 6:** Verify `npm run build` and `npm test` (no tests yet: pass with `--passWithNoTests`) succeed.
- [ ] **Step 7:** Commit `chore: scaffold vite typescript project`.

### Task 2: Shared types, WAV and audio statistics

**Files:**
- Create: `src/types.ts`, `src/audio/wav.ts`, `src/audio/stats.ts`
- Test: `tests/audio/wav.test.ts`, `tests/audio/stats.test.ts`

**Interfaces (produces, `src/types.ts`):**
```ts
export type ModelId = "whisper-tiny.en" | "whisper-base.en" | "whisper-small.en" | "whisper-medium.en" | "whisper-large-v3-turbo" | "web-speech";
export type Condition = "normal" | "simulated-mild" | "simulated-moderate" | "simulated-severe" | "noisy";
export type ClipType = "command" | "sentence" | "free-speech";
export interface ClipTags { condition: Condition; type: ClipType; note: string }
export type ConstraintChoice = "default" | "on" | "off";
export interface CaptureSettings { echoCancellation: ConstraintChoice; noiseSuppression: ConstraintChoice; autoGainControl: ConstraintChoice }
export interface AppliedCapture { echoCancellation: boolean | null; noiseSuppression: boolean | null; autoGainControl: boolean | null; sampleRate: 16000; nativeSampleRate: number }
export interface AudioStats { durationMs: number; peak: number; rmsDbfs: number; clipped: boolean; tooQuiet: boolean }
export interface Clip { id: string; sessionId: string; index: number; createdAt: string; wav: Blob; stats: AudioStats; capture: AppliedCapture; referenceText: string; tags: ClipTags; models: ModelId[] }
export interface Settings { capture: CaptureSettings; selectedModels: ModelId[]; unloadAfterBatch: boolean; timeoutMinMs: number; timeoutMultiplier: number; webSpeechLang: string }
export const DEFAULT_SETTINGS: Settings; // capture all "default", selectedModels ["whisper-tiny.en","whisper-base.en"], unloadAfterBatch false, 60000, 30, "en-GB"
export const DEFAULT_TAGS: ClipTags;     // { condition: "normal", type: "command", note: "" }
```
- `encodeWav(pcm: Float32Array, sampleRate: number): Blob` (16-bit PCM mono, clamped), `decodeWav(buf: ArrayBuffer): { pcm: Float32Array; sampleRate: number }`.
- `computeStats(pcm: Float32Array, sampleRate: number): AudioStats`; `CLIP_THRESHOLD = 0.99`, `QUIET_DBFS = -40` (tooQuiet when RMS below it). RMS of silence is `-Infinity` and must serialise: return `-120` floor.

- [ ] **Step 1: Write failing tests:** `wav round-trips a sine within 1/32768`, `wav header has RIFF, WAVE, 16000 Hz, 16 bit, mono`, `encodeWav clamps values beyond ±1`, `stats flags clipped at peak 0.99`, `stats flags tooQuiet for amplitude 0.001 sine`, `stats of silence gives rmsDbfs -120 and tooQuiet true`, `durationMs = samples / rate * 1000`.
- [ ] **Step 2:** Run `npx vitest run tests/audio`; expect FAIL (modules missing).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS.
- [ ] **Step 5:** Commit `feat: add shared types, wav codec and audio stats`.

### Task 3: Normaliser and accuracy metrics

**Files:**
- Create: `src/metrics/normalise.ts`, `src/metrics/accuracy.ts`, `src/metrics/summary.ts`
- Test: `tests/metrics/normalise.test.ts`, `tests/metrics/accuracy.test.ts`, `tests/metrics/summary.test.ts`

**Interfaces:**
- `NORMALISER_VERSION = "1"`; `normalise(text: string): string`: lowercase; replace digits sequences with English words (0 to 999,999,999, no "and"; decimals read digit by digit after "point"); strip punctuation except intra-word apostrophes; collapse whitespace; trim.
- `interface Accuracy { wer: number | null; subs: number | null; dels: number | null; ins: number | null; cer: number | null; exactMatch: boolean | null }`
- `computeAccuracy(reference: string, hypothesis: string): Accuracy`: all `null` when the normalised reference is empty. WER = (S+D+I)/N over words via Levenshtein alignment with backtrace for counts; CER the same over characters of the normalised strings with spaces removed.
- `isSuspectEmpty(text: string): boolean`: normalised length < 2.
- `median(xs: number[]): number | null`; `summarise(entries: LogEntry[], condition?: Condition): ModelSummary[]` where `ModelSummary = { model: ModelId; runs: number; medianWer: number | null; medianProcessingMs: number | null; medianRtf: number | null; medianFirstTextMs: number | null; failureRate: number }`. Excludes `run.warmup` and `run.concurrentRecording` entries. `LogEntry` is defined in Task 4; Task 3 implementer creates `src/log/schema.ts` types first if absent, exactly as in Task 4.

- [ ] **Step 1: Failing tests:** `normalise("Turn ON the light, please!") === "turn on the light please"`, `normalise("light 3") === "light three"`, `normalise("21 dogs") === "twenty one dogs"`, `normalise("1,200") === "one thousand two hundred"`, `normalise("don't") === "don't"`; `computeAccuracy("turn on light 3", "Turn on light three.").wer === 0` and `exactMatch true`; `computeAccuracy("a b c d", "a x c").` gives `subs 1, dels 1, ins 0, wer 0.5`; `computeAccuracy("a b", "a b c")` gives `ins 1`; `computeAccuracy("", "anything")` all null; `computeAccuracy("   ", "x")` all null; `isSuspectEmpty(" . ") === true`; `median([3,1,2]) === 2`, `median([]) === null`; `summarise` excludes warm-up and concurrent entries and computes `failureRate` as errored / total.
- [ ] **Step 2:** Run; FAIL. **Step 3:** Implement. **Step 4:** Run; PASS.
- [ ] **Step 5:** Commit `feat: add normaliser, wer/cer and summaries`.

### Task 4: Log schema, storage and crash recovery

**Files:**
- Create: `src/log/schema.ts`, `src/log/entry.ts`, `src/store/db.ts`, `src/store/settings.ts`
- Test: `tests/log/entry.test.ts`, `tests/store/db.test.ts` (uses `fake-indexeddb/auto`)

**Interfaces:**
- `src/log/schema.ts`: `LogEntry` typed exactly per spec 13.1 (`backend: "webgpu" | "wasm" | "n/a"`, `mode: "replay" | "live-only"`, `timings.modelLoad: "cold" | "cached" | "none"`, `backendDetail.processing: "on-device" | "cloud" | "unknown" | null`, `error: null | { kind: "crash" | "oom" | "timeout" | "unsupported" | "other"; message: string }`, `events: { type: "interim" | "final" | "error" | "status"; tMs: number; text?: string }[]`). Plus `DeviceInfo` (fields of `device` in 13.1, adding `cores: number | null`, `memoryGb: number | null`) and `isValidTags(t: unknown): t is ClipTags`.
- `src/log/entry.ts`: `buildEntry(input: BuildEntryInput): LogEntry` where `BuildEntryInput = { sessionId; clip: Clip; model: ModelId; engine: "whisper-local" | "web-speech"; backend; backendDetail; mode; device: DeviceInfo; run: LogEntry["run"]; events; finalText: string; timings: Omit<LogEntry["timings"], "rtf">; output: LogEntry["output"]; error; modelVersion: string }`. It computes `rtf` (`processingMs / durationMs`, `null` for live-only or errors), `accuracy` via `computeAccuracy`, `output.suspectEmpty`, `audio.file` as `clip-${String(index).padStart(3,"0")}.wav`, and `versions` from `src/version.ts` and `NORMALISER_VERSION`. `withReference(entry: LogEntry, ref: string): LogEntry` recomputes accuracy.
- `src/store/db.ts` (IndexedDB name `stt-compare`, version 1, via `idb`): stores `clips` (key `id`, index `sessionId`), `entries` (autoIncrement key, index `clipId`), `meta` (key-value). Functions: `openDb()`, `putClip(c)`, `getClip(id)`, `listClips(): Promise<Clip[]>` (by index ascending), `deleteClip(id)` (also its entries), `addEntry(e): Promise<number>`, `putEntry(key, e)`, `listEntries(): Promise<{ key: number; entry: LogEntry }[]>`, `clearAll()`, `setInProgress(m: InProgress | null)`, `getInProgress(): Promise<InProgress | null>` where `InProgress = { sessionId: string; clipId: string; model: ModelId; batchId: string; order: number; clipIndex: number; backend: "webgpu" | "wasm"; startedAt: string }`, `recoverCrash(device: DeviceInfo): Promise<LogEntry | null>` (if a marker exists and its clip exists, writes and returns a crash entry with `error: { kind: "crash", message: "Page closed or crashed during this run (likely out of memory)" }`, then clears the marker).
- `src/store/settings.ts`: `loadSettings(): Settings` (localStorage key `stt-compare.settings`, merged over `DEFAULT_SETTINGS`, invalid model IDs dropped), `saveSettings(s: Settings): void`.

- [ ] **Step 1: Failing tests:** `buildEntry computes rtf = 500/2000 = 0.25`; `buildEntry sets rtf null for live-only`; `buildEntry sets accuracy null when reference empty`; `withReference recomputes wer`; `audio.file is clip-007.wav for index 7`; `entry JSON has exactly the 13.1 top-level keys` (compare sorted key list); `isValidTags rejects condition "mild"`; db: `putClip/listClips round-trip preserves Blob size`; `deleteClip removes its entries`; `recoverCrash writes a crash entry and clears the marker`; `recoverCrash returns null with no marker`; `clearAll empties everything`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: add log schema, indexeddb store and crash recovery`.

### Task 5: Recorder (AudioWorklet)

**Files:**
- Create: `src/audio/recorder-worklet.ts` (loaded via `new URL("./recorder-worklet.ts", import.meta.url)` with Vite `?worker&url` or `?url` as appropriate), `src/audio/recorder.ts`, `src/audio/resample.ts`

**Interfaces:**
- `class Recorder { start(capture: CaptureSettings, onLevel: (rms: number, peak: number) => void): Promise<void>; stop(): Promise<RecordingResult>; get recording(): boolean; get stream(): MediaStream | null }`, `RecordingResult = { pcm16k: Float32Array; nativeSampleRate: number; applied: AppliedCapture; stats: AudioStats; startedAt: number /* performance.now at start */ }`.
- Constraints: a choice of `"default"` omits the key; `"on"`/`"off"` sets `true`/`false`. `applied` from `track.getSettings()` (missing values become `null`).
- Worklet posts 128-frame Float32 chunks; main thread concatenates. Level callback at most every 50 ms.
- Stats computed on native-rate PCM (peak, clipped) but `durationMs` from 16 kHz PCM; `tooQuiet` from native RMS.
- `resampleTo16k(pcm: Float32Array, fromRate: number): Promise<Float32Array>` via `OfflineAudioContext(1, ceil(len*16000/fromRate), 16000)`; returns input unchanged if `fromRate === 16000`.
- On stop: stop all tracks, close the AudioContext.

- [ ] **Step 1:** Implement (browser-only; no unit tests).
- [ ] **Step 2:** Verify `npm run build` passes. Browser verification happens in Task 12.
- [ ] **Step 3:** Commit `feat: add audioworklet recorder with 16 khz resampling`.

### Task 6: Engine interface, catalogue, device info and model cache

**Files:**
- Create: `src/engines/types.ts`, `src/models/catalogue.ts`, `src/device/device-info.ts`, `src/models/cache.ts`
- Test: `tests/models/catalogue.test.ts`

**Interfaces:**
- `src/engines/types.ts`: `SttEngine` and `SttEvent` exactly as spec 7.2.
- `src/models/catalogue.ts`: `interface CatalogueEntry { id: ModelId; label: string; engine: "whisper-local" | "web-speech"; mode: "replay" | "live-only"; repo?: string; revision?: string; generate?: Record<string, unknown>; approxSizeMb: { webgpu: number; wasm: number } | null }`; `CATALOGUE: CatalogueEntry[]` from the table above (label e.g. "Whisper tiny.en", Web Speech label "Web Speech API"); `getEntry(id)`; `selectDtype(id, backend: "webgpu" | "wasm", hasShaderF16: boolean): Record<string, string>` per the precision table; `requiredFiles(id, dtype): string[]` (the encoder and decoder ONNX file names for that dtype using suffixes `""` fp32, `_fp16`, `_q4`, `_q4f16`, `_quantized` for q8, plus `config.json`, `generation_config.json`, `preprocessor_config.json`, `tokenizer.json`, `tokenizer_config.json`; include `encoder_model.onnx_data` only for large-v3-turbo fp32 encoder).
- `src/device/device-info.ts`: `detectBackend(): Promise<{ backend: "webgpu" | "wasm"; reason: string; hasShaderF16: boolean; adapterInfo: string | null }>` (explicit `navigator.gpu?.requestAdapter()`; works in window and worker); `getDeviceInfo(): Promise<DeviceInfo>` (userAgent, `userAgentData` platform if present else `navigator.platform`, `deviceMemory`, `hardwareConcurrency`, WebGPU, adapter, `storage.persisted()`), `storageEstimate(): Promise<{ usage: number; quota: number } | null>`, `requestPersistence(): Promise<boolean>`, `wasmThreads(): number` (`crossOriginIsolated ? min(4, hardwareConcurrency ?? 1) : 1`).
- `src/models/cache.ts`: `CACHE_NAME` (verify Transformers.js v4's browser cache name in `node_modules/@huggingface/transformers`; v3 used `"transformers-cache"`). If v4 exposes a model registry API for cache status or deletion, use it and keep these signatures: `cachedState(id: ModelId, dtype): Promise<{ cached: boolean; bytes: number }>` (all `requiredFiles` present under URLs containing `/${repo}/resolve/${revision}/`; size from `content-length` headers, never reading bodies), `deleteModel(id): Promise<void>` (all keys for that repo), `deleteAllModels(): Promise<void>`.

- [ ] **Step 1: Failing tests:** `selectDtype("whisper-base.en","webgpu",false)` equals `{encoder_model:"fp32",decoder_model_merged:"q4"}`; `selectDtype("whisper-large-v3-turbo","webgpu",true).encoder_model === "fp16"`; `...,false).encoder_model === "q4"`; `selectDtype(any,"wasm",x)` all `"q8"`; `requiredFiles("whisper-tiny.en",{encoder_model:"q8",decoder_model_merged:"q8"})` contains `onnx/encoder_model_quantized.onnx` and `onnx/decoder_model_merged_quantized.onnx`; every Whisper entry has a 40-hex revision; turbo `generate` is `{language:"en",task:"transcribe"}`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; `npm run build` passes.
- [ ] **Step 5:** Commit `feat: add engine interface, model catalogue, device info and cache manager`.

### Task 7: Whisper worker and adapter

**Files:**
- Create: `src/engines/whisper/protocol.ts`, `src/engines/whisper/whisper.worker.ts`, `src/engines/whisper/whisper-engine.ts`, `src/engines/whisper/options.ts`
- Test: `tests/engines/whisper-options.test.ts`

**Interfaces:**
- `protocol.ts` messages. Main to worker: `{ type: "load"; reqId: number; modelId: ModelId; repo: string; revision: string; device: "webgpu" | "wasm"; dtype: Record<string,string>; numThreads: number }`, `{ type: "transcribe"; reqId; audio: Float32Array; options: Record<string, unknown> }` (audio transferred), `{ type: "dispose"; reqId }`. Worker to main: `{ type: "progress"; reqId; file: string; loaded: number; total: number }`, `{ type: "loaded"; reqId; loadMs: number }`, `{ type: "token"; reqId; text: string }` (cumulative text so far), `{ type: "result"; reqId; text: string; generateMs: number }`, `{ type: "error"; reqId; kind: "oom" | "unsupported" | "other"; message: string }`, `{ type: "disposed"; reqId }`.
- Worker: sets `env.allowLocalModels = false`, `env.backends.onnx.wasm.numThreads`; `pipeline("automatic-speech-recognition", repo, { device, dtype, revision, progress_callback })`; streams tokens via the v4 Whisper streamer (verify class name, e.g. `WhisperTextStreamer`, `skip_prompt: true`); measures `generateMs` with `performance.now()`; error classification: message matching `/out of memory|OOM|allocation|Failed to allocate|device (was )?lost/i` is `oom`, WebGPU/WASM feature errors are `unsupported`.
- `options.ts`: `whisperGenerateOptions(id: ModelId, durationMs: number): Record<string, unknown>`: catalogue `generate` options; plus `{ chunk_length_s: 30, stride_length_s: 5 }` when `durationMs > 30000`; always `return_timestamps: false`.
- `whisper-engine.ts`: `class WhisperEngine implements SttEngine` (`id "whisper-local"`, `mode "replay"`). Extra members: `loadedModel: ModelId | null`, `backend`, `dtype`, `threads`, `load(id: ModelId, onProgress?: (loaded: number, total: number) => void): Promise<{ loadMs: number }>` (aggregates progress across files; disposes any other loaded model first), `transcribe(audio: Float32Array, opts: { durationMs: number; timeoutMs: number }): Promise<{ text: string; generateMs: number; processingMs: number; firstTextMs: number }>` (emits `interim` per token and `final`, `tMs` relative to the post; on timeout terminates and recreates the worker, sets `loadedModel = null`, rejects with `{ kind: "timeout" }`; on worker `onerror` likewise with `kind: "crash"`), `unload(): Promise<void>`. `init(opts)` calls `load`. Rejections use `class EngineError extends Error { kind: LogEntry error kind }`.
- Warm-up is the caller's job (Task 8) using `transcribe(new Float32Array(16000), ...)`.

- [ ] **Step 1: Failing tests:** `whisperGenerateOptions("whisper-tiny.en", 5000)` has no `chunk_length_s` and `return_timestamps false`; with `45000` has `chunk_length_s 30, stride_length_s 5`; turbo includes `language "en"`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement all four files. **Step 4:** PASS; `npm run build` passes (worker bundles).
- [ ] **Step 5:** Commit `feat: add whisper worker and engine adapter`.

### Task 8: Batch queue runner

**Files:**
- Create: `src/queue/runner.ts`, `src/queue/order.ts`
- Test: `tests/queue/order.test.ts`, `tests/queue/runner.test.ts` (fake engine, `fake-indexeddb`)

**Interfaces:**
- `order.ts`: `shuffle<T>(xs: T[], rand: () => number): T[]` (Fisher-Yates, non-mutating); `planBatch(pending: PendingRun[], loaded: ModelId | null, rand): { model: ModelId; clipIds: string[] }[]` where `PendingRun = { clipId: string; clipIndex: number; model: ModelId }`: groups by model, shuffles model order, then if `loaded` is in the batch moves it first; clips within a model sorted by `clipIndex`.
- `runner.ts`: `interface ReplayEngine { loadedModel: ModelId | null; backend; dtype; threads; load(...); transcribe(...); unload(); on(...) }` (the `WhisperEngine` surface). `class QueueRunner` constructed with `{ engine: ReplayEngine; sessionId: string; device: () => DeviceInfo; settings: () => Settings; isRecording: () => boolean; isCached: (id: ModelId) => Promise<boolean>; confirmDownload: (id: ModelId) => Promise<boolean>; rand?: () => number }`. Methods: `enqueue(clip: Clip, models: ModelId[]): void` (replay models only), `remove(clipId)`, `start(): void` (loops batches while pending), `on("run", cb: (s: RunState) => void)`, `on("idle", cb)`. `RunState = { clipId; model: ModelId; status: "queued" | "loading" | "running" | "done" | "error"; interimText: string; entry?: LogEntry; progress?: number }`.
- Batch algorithm: snapshot pending into a batch with a new `batchId` (`crypto.randomUUID()`); for each planned model: if not cached, `confirmDownload`; declined gives error entries `{ kind: "other", message: "Download declined" }` and continues. Load if not loaded (`modelLoad` is `"cold"` if it was not cached before, else `"cached"`; `"none"` when already loaded); after each load run one warm-up on 1 s of silence and store it with `run.warmup: true`. For each clip: write the in-progress marker, decode WAV, `transcribe`, compute `concurrentRecording` as `isRecording()` at start or end, build entry (Task 4), `addEntry`, clear marker, emit. Runs for deleted clips are skipped. On engine errors record the error entry and continue; after `timeout` or `crash` the next run reloads. After the batch, if `unloadAfterBatch`, `unload()`. Clips enqueued during a batch wait for the next.

- [ ] **Step 1: Failing tests:** `shuffle is deterministic for a seeded rand and does not mutate`; `planBatch groups by model and sorts clips by index`; `planBatch puts the loaded model first`; runner with fake engine: `processes two clips x two models with exactly two loads`; `first measured run after each load is preceded by a warm-up entry`; `already-loaded model logs modelLoad "none"`; `declined download yields error entries and continues to next model`; `clip enqueued mid-batch waits for next batch`; `concurrentRecording true when isRecording returns true`; `timeout error is logged and next run reloads`; `removed clip is skipped`; `in-progress marker is cleared after each run`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: add model-by-model batch queue runner`.

### Task 9: Web Speech adapter

**Files:**
- Create: `src/engines/web-speech/web-speech-engine.ts`, `src/engines/web-speech/revisions.ts`
- Test: `tests/engines/revisions.test.ts`

**Interfaces:**
- `revisions.ts`: `class InterimTracker { push(text: string): void; get count(): number; get revisions(): number }`: a revision is an interim whose text is not an extension of the previous interim (after trimming).
- `web-speech-engine.ts`: `isWebSpeechSupported(): boolean`; `class WebSpeechEngine implements SttEngine` (`id "web-speech"`, `mode "live-only"`), constructed with `lang`. `start()` at recording start (`tMs` origin), `continuous = true`, `interimResults = true`; concatenates final results; `stop()` resolves after the `end` event or 5 s, returning `{ finalText; firstTextMs: number | null; processingMs: number /* stop to last final */; confidence: number | null /* mean */; interimCount; revisions; processing: "on-device" | "cloud" | "unknown" }`. Processing mode: if `processLocally` property exists, use its value; else `"unknown"`. Error events map `not-allowed`/`service-not-allowed`/`audio-capture` to `unsupported`, others to `other`.

- [ ] **Step 1: Failing tests:** tracker `["turn","turn on","turn on the"]` gives count 3, revisions 0; `["turn of","turn on"]` gives revisions 1.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS; build passes.
- [ ] **Step 5:** Commit `feat: add web speech live adapter`.

### Task 10: Export

**Files:**
- Create: `src/log/export.ts`
- Test: `tests/log/export.test.ts`

**Interfaces:**
- `toJson(entries: LogEntry[]): string` (pretty, array); `toCsv(entries: LogEntry[]): string`: one row per entry, columns are dotted paths of all leaf fields in schema order (`events` serialised as JSON in one column), RFC 4180 quoting; `buildZip(entries: LogEntry[], clips: Clip[]): Promise<Blob>` via `fflate.zipSync` containing `log.json`, `log.csv`, `audio/clip-NNN.wav`; `downloadBlob(blob: Blob, filename: string): void`. Filenames `stt-compare-${sessionId.slice(0,8)}-${YYYYMMDD-HHmm}.{json|csv|zip}`.

- [ ] **Step 1: Failing tests:** `csv header contains timings.processingMs and accuracy.wer`; `csv quotes a transcript containing a comma and a quote`; `json parses back to equal entries`; `zip contains log.json, log.csv and audio/clip-001.wav` (unzip with `fflate.unzipSync`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: add json, csv and zip export`.

### Task 11: User interface

**Files:**
- Create: `src/state/store.ts`, `src/app.ts`, `src/ui/dom.ts`, `src/ui/mic.ts`, `src/ui/model-select.ts`, `src/ui/clip-list.ts`, `src/ui/panels/models-panel.ts`, `src/ui/panels/settings-panel.ts`, `src/ui/panels/info-panel.ts`, `src/ui/panels/summary-panel.ts`, `src/ui/dialog.ts`
- Modify: `src/main.ts`, `src/styles.css`

**Interfaces:**
- `store.ts`: `createStore<S>(initial: S): { get(): S; set(patch: Partial<S> | ((s: S) => Partial<S>)): void; subscribe(cb: (s: S) => void): () => void }`. `AppState = { sessionId; settings: Settings; device: DeviceInfo | null; backend; clips: Clip[]; runs: Record<string /* `${clipId}:${model}` */, RunState>; entries: { key: number; entry: LogEntry }[]; recording: boolean; level: number; elapsedMs: number; modelStates: Record<ModelId, { cached: boolean; bytes: number; downloading: number | null }>; storage: { usage: number; quota: number } | null; webSpeechSupported: boolean }`.
- `dom.ts`: `h(tag, attrs, ...children)` helper.
- `dialog.ts`: `confirmDialog(title: string, body: string, confirmLabel: string): Promise<boolean>` using `<dialog>`.
- `app.ts`: wires everything. On load: `getDeviceInfo`, `detectBackend`, `recoverCrash`, then if clips from earlier sessions exist, `confirmDialog("Previous session found", ..., "Restore")` (decline clears all). Recording flow: mic click starts `Recorder` and, if `web-speech` selected and supported, `WebSpeechEngine.start()`; second click stops both, builds the `Clip` (index = max + 1, tags `DEFAULT_TAGS`, models = current selection), stores it, enqueues replay models, writes the Web Speech entry once `stop()` resolves (`engine "web-speech"`, `backend "n/a"`, `mode "live-only"`, `modelLoad "none"`), starts the runner. Reference text edits (debounced 400 ms) update the clip and recompute all its entries with `withReference`. Re-run enqueues the clip with the current replay selection. Delete calls `runner.remove` and `deleteClip`.
- Layout per spec section 14: header with buttons opening panels (Models, Settings, Info, Summary, Export); model selector as toggle chips (Web Speech disabled with "Not supported" when unsupported); central mic button (min 96 px, `aria-pressed`, label "Start recording" / "Stop recording"), level meter, elapsed time; clip list newest first. Each clip: play button (object URL of the WAV), duration, quiet/clipped warnings, reference text input, condition and type selects, note input, re-run and delete buttons, and one result row per model: label, backend, transcript (interim while running), status, processing time, WER. Status region `aria-live="polite"`. At widths below 640 px rows stack.
- Models panel: per model state, size, Download (progress bar), Delete; Delete all; storage usage and persistence; note that each site address has its own cache. Download loads the model in the engine with progress then unloads; never while the runner is mid-batch (button disabled with reason).
- Settings panel: three capture selects (Browser default / On / Off), unload after batch, timeout minimum and multiplier, Web Speech language. Persist via `saveSettings`.
- Info panel: device info, backend and reason, threads, cross-origin isolation, versions.
- Summary panel: `summarise` table with condition filter; Web Speech shown with first text and finalisation medians.
- Export: consent dialog ("Exports stay on this device. Nothing is uploaded. Files contain your voice recordings and transcripts.") then JSON, CSV or ZIP. "Clear all" with confirmation.

- [ ] **Step 1:** Implement store and components.
- [ ] **Step 2:** `npm run build` and `npm test` pass.
- [ ] **Step 3:** Commit `feat: add user interface`.

### Task 12: Browser verification and fixes

- [ ] **Step 1:** Run `npm run dev`; open in the browser pane. Check: page loads with no console errors; `crossOriginIsolated` is true in Info; models panel lists five Whisper models.
- [ ] **Step 2:** Download Whisper tiny.en from the panel; progress shows; state becomes cached with a size; Hugging Face downloads work under COEP. If they fail, apply the spec section 16 fallback (remove both headers everywhere) and note it in the README.
- [ ] **Step 3:** Recording cannot be exercised without a microphone in automation; verify instead by injecting a synthetic clip through a dev-only hook (`window.__sttDebug.addClip(pcm16k)` registered only when `import.meta.env.DEV`) and confirm: the clip appears, plays, runs through tiny.en with a warm-up entry, shows transcript and timing, WER updates when reference text is typed, export ZIP downloads.
- [ ] **Step 4:** Check layout at 375 px width and keyboard focus order.
- [ ] **Step 5:** Fix defects found; commit `fix: ...` per defect.
- [ ] **Step 6:** Update README: purpose, commands, Netlify deploy steps, phone testing via tunnel, known limitations (iOS Web Speech coexistence untested, real-device testing pending).
