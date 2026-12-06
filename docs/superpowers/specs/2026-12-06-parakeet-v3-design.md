# Parakeet TDT 0.6B v3 model - design

## Intent
Add NVIDIA Parakeet TDT 0.6B v3 (multilingual, 25 European languages incl. English) to the STT comparison app so it can be compared against the existing Whisper, distil-Whisper and Moonshine models on the user's own recordings. This is for testing and comparison, not production. It is the first model with a different architecture family and the first not runnable through Transformers.js.

## Goals
- Parakeet v3 appears in the model browser and works in the Record, Live (single-select) and batch/queue flows like any other local replay model.
- Runs fully in the browser on WebGPU and on WASM, no backend.
- Same download, cache, progress, OOM-handling and timeout behaviour as existing local models.
- Model files come only from credible sources (the official-style `istupakov/parakeet-tdt-0.6b-v3-onnx` repo, license cc-by-4.0), with a pinned revision.

## Non-goals
- Streaming/live-only transcription (replay mode only, like Moonshine).
- Word timestamps, punctuation tuning, language selection UI. Language is auto-detected by the model.
- Audio longer than the encoder window: v1 sets a 30 s clip limit (`maxClipMs`), like Moonshine. Chunking is a later improvement.
- Converting to fp16 or hosting our own weights. The user may do that later; the design must make swapping the repo/precision a catalogue-only change.
- Parakeet v2, CTC, or 1.1B variants.

## Anti-goals
- Do not destabilise the Transformers.js worker or the existing models.
- Do not depend on young third-party libraries (`parakeet.js`) or unvetted community repos.

## Constraints (from the codebase)
- Static browser-only app (Vite, Vercel), COOP/COEP set, multi-threaded WASM when cross-origin isolated.
- `onnxruntime-web` is already a direct dependency with self-hosted WASM/MJS assets, configured in `src/engines/local/local.worker.ts`.
- `LocalEngine` (`src/engines/local/local-engine.ts`) drives one shared worker via `protocol.ts`; no WebGPU-to-WASM fallback; worker is terminated on stop/timeout/dispose; one request at a time.
- `src/models/cache.ts` reads the Cache API directly (cache `transformers-cache`, key `https://huggingface.co/{repo}/resolve/{revision}/{file}`) and decides "downloaded" from `requiredFiles` + `content-length`. A new engine must write to the same cache and key scheme.
- Catalogue (`src/models/catalogue.ts`) pins repo + revision (checked by `tests/models/hf-listings.test.ts` and fixtures). `FamilyId` is a closed union; `family-icons.ts` is exhaustive.
- Audio is 16 kHz mono Float32.

## Approaches considered
1. **Separate Parakeet worker, routed by family (chosen).** `LocalEngine` dispatches Parakeet loads/transcribes to a new worker that does mel features, encoder, and the TDT decode loop on `onnxruntime-web`. Transformers.js worker untouched. Trade-off: some duplicated plumbing (progress, error classification), but isolation and clean ownership.
2. Branch inside the existing worker. Fewer files but mixes two runtimes and message shapes; rejected.
3. Use `parakeet.js`. Least code but v0.0.3, unpinned behaviour; rejected on robustness grounds.

## Decisions (user)
- Use the official-style istupakov export, fp32 weights on WebGPU (encoder 2.44 GB external data + 41.8 MB graph, decoder_joint 72.5 MB), int8 on WASM (encoder 652 MB, decoder_joint int8 18.2 MB). Sizes are accepted for a test model.
- Separate worker approach above.

## Design
- **Family:** new `parakeet` family in `families.ts` (FamilyId, FAMILIES, icon in `family-icons.ts`) with `maxClipMs: 30000`, its own `selectDtype` (fp32 on WebGPU, int8 on WASM) and `requiredFiles` (encoder graph + external data or int8 file, decoder_joint, preprocessor, vocab).
- **Catalogue entry:** `parakeet-tdt-0.6b-v3`, engine `local`, mode `replay`, size large, largeData true, repo `istupakov/parakeet-tdt-0.6b-v3-onnx`, revision pinned to a commit SHA, `approxSizeMb` webgpu about 2560, wasm about 670.
- **Worker:** `src/engines/parakeet/parakeet.worker.ts` with the same message shapes as `protocol.ts` where possible (load/transcribe/dispose; progress/loaded/result/error). It downloads files through the shared cache helper (writing the standard cache key), creates ORT sessions (encoder, decoder_joint, preprocessor), runs greedy TDT decoding, and returns text. Token streaming (`interim`) is optional; final-only is acceptable for v1.
- **Preprocessing:** use the export's `nemo128.onnx` mel preprocessor if it runs on ORT-web; otherwise implement 128-bin log-mel in JS. Decided by the spike.
- **Decoding:** greedy TDT: decoder_joint returns token logits plus duration logits (8193 tokens incl. blank at 8192, 5 duration classes per the WebGPU repo's notes); advance by predicted duration, cap symbols per step. Exact tensor names, state shapes and constants are taken from the ONNX graphs and the `onnx-asr` reference, not assumed.
- **Routing:** `LocalEngine` picks the worker by family; `detectBackend`, dtype selection, load timeout, OOM classification and stop/terminate behaviour are reused.
- **Tests:** catalogue/families/hf-listings/fixtures updated; unit tests for the TDT decoder and vocab/token joining with synthetic logits; `local-engine` test with `FakeWorker` for routing. Real-model verification is manual in the browser.

## Spike first (throwaway)
Before integrating, a standalone throwaway page/script loads the int8 and fp32 graphs in `onnxruntime-web`, runs one WAV end to end, and answers: does `nemo128.onnx` run on ORT-web (WASM and WebGPU, STFT op), does int8 work on WASM, what are the exact IO names/shapes/constants, does fp32 external data load on WebGPU within memory. Findings update this doc before the plan is written. Spike code is deleted or rewritten, not kept.

## Spike findings (2026-12-06, WASM, int8, onnxruntime-web in Node)
Repo revision `8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce`. A 5.5 s synthetic clip decoded exactly, identical to onnxruntime-node.
- `nemo128.onnx`: in `waveforms` f32 [B,N], `waveforms_lens` i64 [B]; out `features` f32 [B,128,T], `features_lens` i64. Runs on ORT-web WASM, so no JS mel needed.
- Encoder: in `audio_signal` [B,128,T], `length`; out `outputs` [B,1024,T/8], `encoded_lengths`.
- `decoder_joint`: in `encoder_outputs` f32 [B,1024,1] (one frame), `targets` i32 [B,1], `target_length` i32 [B], `input_states_1/2` f32 [2,B,640]; out `outputs` [.,.,.,8198] (8193 token logits then 5 duration logits), `output_states_1/2`.
- `vocab.txt`: lines `token id`; 8193 lines, last is `<blk>` (blank = 8192). Word-start marker is U+2581.
- Greedy TDT: start with last token = blank and zero states; per frame t: argmax token, argmax duration (0-4); on non-blank update states and last token; if duration > 0 then t += duration and reset emitted, else if blank or emitted == 10 then t += 1 and reset.
- Still unverified: fp32 encoder (2.44 GB external data) on WebGPU, and decoder_joint on WebGPU vs WASM. These are checked in the real worker (Task 3) and manual verification (Task 5); failure stops work and is reported.

## Left to the builder
Worker file layout, shared download helper extraction vs duplication, exact decoder constants, memory management of the 2.4 GB external-data load, progress reporting granularity, icon shape, error messages.

## Calls made while writing (author's calls, not user decisions)
- **Spike-gated plan.** The plan has a Phase 0 spike and a gate. If fp32 cannot load on WebGPU, or the preprocessor cannot run on ORT-web, work stops and the finding is reported to the user before choosing a fallback (int8 on WebGPU, WASM-only for this family, or JS log-mel). No fallback is built speculatively.
- **Partial downloads:** a file is written to the cache only after a complete, size-verified response. Updated after browser testing showed large Hugging Face transfers dropping at about 550 MB: a dropped or short transfer resumes with a Range request (up to 5 retries) and restarts if the server ignores Range. The 30 min load timeout is kept; a timeout or failure leaves no cache entry. Large files are streamed to the cache, not buffered whole in memory, where the Cache API allows.
- **dtype shape:** reuse the existing `dtype` record keys (`encoder_model`, `decoder_model_merged` map to the Parakeet encoder and decoder_joint) so the log schema, export and `live-page.ts` `dtypeText` stay unchanged; `requiredFiles` maps keys to Parakeet filenames.
- **Worker lifecycle:** terminate the other worker when the family switches, so two large models never sit in memory together. Reload cost when alternating is accepted.
- **Execution provider for decoder_joint:** measured in the spike (WebGPU vs WASM for the per-step loop); not assumed.
- **Revision and fixtures:** builder fetches the repo listing, pins the commit SHA and captures the `hf-listings` fixture. cc-by-4.0 attribution goes in the README (credits), no UI surface.

## Open risks
- fp32 2.4 GB encoder may fail on low-memory GPUs/devices (existing OOM classification should surface this).
- STFT/preprocessor op support on ORT-web is unverified.
- The 35 s encoder window is from a third-party note; the 30 s clip limit is deliberately below it.
- Parakeet v3 is reported to occasionally drop whole sentences (HF discussion); worth checking during comparison.
