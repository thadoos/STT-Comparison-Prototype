# Speech-to-Text Comparison Prototype

A static web app for comparing speech-to-text (STT) engines on real devices with real speech. It records short clips in the browser, runs them through several engines, and logs transcripts, accuracy, timings and device details for export and analysis. All processing happens on the device; there is no backend.

## Goals

- Find out which models can run at all on which devices (desktop, phone, WebGPU or WebAssembly only), and where they run out of memory, time out or are unsupported.
- Measure how accurate each model is (word error rate) on the same recordings, and how that changes with speaking condition (normal, simulated speech difficulty, noisy).
- Measure speed: processing time, time to first text, real-time factor and model load time, cold and cached.
- Compare the same model on WebGPU and on WebAssembly.
- Compare local models against the browser's Web Speech API, in real time as well as on recorded clips.
- Keep comparisons fair and repeatable: same clips, same normalisation, one model at a time, with every run logged.
- Support offline use, so models run without a network connection once downloaded.

## Features

- **Record:** record clips, or read from a shuffled list of sentences that becomes the reference text. Edit the reference text at any time and accuracy recomputes. Tag clips by condition and type, then run every selected model on each clip.
- **Compare:** a matrix with one column per model on each backend, with mean, median and worst values, filterable by model and tag.
- **Live:** continuous transcription from the microphone with one model at a time, with latency and real-time-factor stats.
- **Models:** browse, download and delete models per backend, and see how much storage is used.
- **Settings and Info:** microphone constraints, timeouts, and device and backend details.
- **Export:** JSON (clips and results, no audio), CSV, or a ZIP of the logs and WAV files, behind a consent notice.
- **Import:** merge a JSON export from another site (for example local into the deployed one). Nothing is overwritten. Imported clips have no audio, so they cannot be played or re-run.

Record and Live share the same model selector. Record selects several models to run on each clip; Live selects one.

## Engines and models

- **Local models**, run with [Transformers.js](https://github.com/huggingface/transformers.js) in a web worker:
  - Whisper: tiny.en, base.en, small.en, medium.en, large-v3-turbo
  - Distil-Whisper: small.en, large-v3.5
  - Moonshine: tiny, base (clips over 30 seconds are rejected)
- **Parakeet TDT 0.6B v3** (NVIDIA, 25 European languages), run directly on [ONNX Runtime Web](https://onnxruntime.ai/) in its own web worker, using the ONNX export [istupakov/parakeet-tdt-0.6b-v3-onnx](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) (CC-BY-4.0). WebGPU uses the fp32 encoder (about 2.5 GB download) and WebAssembly the int8 encoder (about 670 MB, single-threaded, so slower than the threaded Whisper models on WebAssembly). Clips over 30 seconds are rejected. Large files are stored in the browser cache as 64 MB parts, and an interrupted download resumes where it stopped.
- **Backends:** WebGPU and WebAssembly. A model on one backend is a separate variant with its own files, downloaded and deleted separately. WebGPU never falls back to WebAssembly, and WebGPU downloads are offered only when WebGPU is detected.
- **Web Speech API:** live only, so it cannot replay saved clips. Whether it ran in the cloud or on the device is logged where the browser reports it.

Model files are downloaded from Hugging Face on demand, and only from the Models panel.

## How comparison works

- A shared, versioned normaliser (lowercase, no punctuation, digits to words) feeds word error rate (WER), WER with punctuation, character error rate and exact match.
- Timings are processing time, time to first text, real-time factor (processing time divided by audio duration) and model load time.
- To keep runs fair, models run one at a time in a shuffled order per batch, each load is followed by a discarded silent warm-up, and runs that overlap a recording are flagged.
- Failures are classified as crash, out of memory, timeout, unsupported or other, so "cannot run on this device" is data too.
- Each run is logged with the device, capture settings and library versions.

## Privacy

Audio never leaves the device. Clips are stored as 16 kHz mono WAV in IndexedDB, settings in localStorage and models in the browser cache. The only network traffic is loading the app, downloading model files from Hugging Face, and Web Speech where the browser processes speech in the cloud. Data leaves the device only when you export it.

## Requirements

- Node 22 or later
- npm

## Commands

```
npm install      # install dependencies
npm run dev      # development server at http://localhost:5173
npm test         # unit tests
npm run build    # type check and production build into dist/
npm run preview  # serve the production build locally
```

## Project layout

- `src/audio`, `src/live`: recording, resampling and live transcription
- `src/engines`: local-model and Web Speech engines
- `src/models`, `src/device`: model catalogue, variants, and backend detection
- `src/queue`, `src/metrics`, `src/log`: running clips, accuracy and timing metrics, and the run log, export and import
- `src/store`, `src/state`: IndexedDB storage, settings and app state
- `src/ui`, `src/script`: pages, panels and the reference sentences
- `scripts/`: Vite plugins (service worker, development samples)
- `docs/`: requirements and design notes

## Deployment (Vercel)

Connect the repository to Vercel. Vercel detects Vite and uses `npm run build` with the `dist` output directory. `vercel.json` overrides the install command to set `ONNXRUNTIME_NODE_INSTALL=skip` to skip the CUDA download of `onnxruntime-node`. The same file sets the `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers required for cross-origin isolation (multi-threaded WebAssembly).

## Offline use

Production builds register a service worker (`sw.js`, generated by a small Vite plugin in `scripts/service-worker.ts`). On the first visit it stores the app files: the page, scripts, styles, audio worklet, local-model worker and the self-hosted ONNX Runtime files (about 41 MB). Later visits load them from the cache, so the app opens without a network connection. Downloaded models are kept separately by Transformers.js in its own cache (`transformers-cache`); the service worker neither handles model requests nor deletes that cache. Download each model once per backend (WebGPU and WASM use different files) in the Models panel while online to use it offline; only downloaded models can be selected.

The service worker is not registered by the development server. A new deploy installs a new cache on the next visit and removes the previous app cache.

## Testing on a phone

Microphone access and service workers require HTTPS. Use a Vercel preview deployment, or expose the dev server through a tunnel, for example:

```
cloudflared tunnel --url http://localhost:5173
```

Each origin has its own model cache, so models must be downloaded again for every new origin, including every new tunnel URL.

## Development samples

In development, clips can be added without a microphone. Samples live in `dev-samples/` (WAV files are gitignored). The development server serves them at `/dev-samples/`; the folder is outside `public/`, so samples are never copied into production builds. Generate samples on macOS with `say` and `afconvert`:

```
mkdir -p dev-samples
say -o /tmp/sample-1.aiff "The quick brown fox jumps over the lazy dog"
afconvert -f WAVE -d LEI16@16000 -c 1 /tmp/sample-1.aiff dev-samples/sample-1.wav
```

Then run in the browser console:

```js
await __sttDebug.addClipFromUrl("/dev-samples/sample-1.wav", "The quick brown fox jumps over the lazy dog");
```

`__sttDebug` also provides `addClip(pcm16k, referenceText)` and `state()`. It is registered only in development and is absent from production builds. Clips added through it carry the tag note `debug`.

Do not collect real test data on the development origin (`localhost`). Its clips, logs and model cache are separate from the deployed site's, and development builds include the debug hook. Collect real data on the deployed site only.

## Browser support

- Chrome and Edge on desktop and Android
- Safari 26 or later on iOS and macOS
- Firefox lacks the Web Speech API; local-model replay still works where WebAssembly is available

## Known limitations

- Safari below 26 has no WebGPU and is unsupported.
- Medium and large models are likely to fail on phones, and are most likely to need desktop WebGPU.
- Sharing the iOS microphone between the recorder and Web Speech is untested.
- Testing on real devices is pending.
- The ONNX Runtime WebAssembly files are self-hosted and are not fetched from a CDN.
- Cloud STT services (for example Deepgram or AssemblyAI) and other local models are not implemented.
