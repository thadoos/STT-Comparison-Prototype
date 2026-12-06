# Model families: design

Date: 2026-12-06. Builds on `2026-12-05-stt-comparison-design.md` (section 7.2 planned an engine registry that was never built).

## Intent and why

The app compares speech-to-text models on the same clips. Today the model list is closed: `ModelId` is a hard-coded union, and "local model" means "Whisper" in about 40 places. The tester wants to add Distil-Whisper and Moonshine to the comparison, and to be able to add further local models later without touching selection, queue, metrics or UI code.

## Goals

- A **model family registry**: each family says how its models pick dtypes, which files they need, how they are run (generate options, chunking, token streaming) and how they are labelled.
- The catalogue stays the single source of truth for which models exist. `ModelId` and the variant types derive from it.
- Add Distil-Whisper (`distil-small.en`, `distil-large-v3.5`) and Moonshine (`moonshine-tiny`, `moonshine-base`). Both run on WebGPU and WASM, like Whisper.
- Existing data keeps working: stored settings, clips, log entries, in-progress markers and exports. Variant keys stay `<model>@<backend>`.
- One local engine and one worker, shared by all families, so load, timeout, OOM and crash handling stay in one place.

## Non-goals

- CDLI fine-tunes (no ONNX builds exist; revisit later).
- Cloud or server engines, sherpa-onnx, Parakeet.
- Changing how Web Speech works. It stays its own engine and its own `web-speech` key.
- New UI beyond what is needed to show the new models (they appear in the existing models panel, selector, results and metrics like the Whisper models do).

## Anti-goals

- Per-family engine classes or workers that duplicate load, timeout and OOM logic.
- Any change that makes existing logs, clips or settings unreadable.
- "Whisper" names left on code that now handles any local model.

## Approaches considered

1. **Model families (chosen).** A registry of families; one transformers.js engine and worker parameterised by family. Trades a wide mechanical rename for one shared, well-tested load/run path.
2. One engine class and worker per family. More isolated, but triplicates the delicate load/timeout/crash code. Rejected.

## Design

**Types.** `ModelId` becomes a union derived from the catalogue (`as const` data), so adding a model is a catalogue entry. `WhisperModelId`, `WhisperVariantKey`, `isWhisperVariantKey`, `whisperVariantOf`, `WHISPER_*` and `WhisperBackend` are renamed to `LocalModelId`, `LocalVariantKey`, `isLocalVariantKey`, `localVariantOf`, `LOCAL_*` and `LocalBackend`. `VariantKey` stays `LocalVariantKey | "web-speech"`. Keys keep the `<model>@<backend>` shape, so stored data is unchanged.

**Registry (`src/models/families.ts`).** Each `ModelFamily` has: `id` (`whisper`, `distil-whisper`, `moonshine`), `label`, `selectDtype(entry, backend, hasShaderF16)`, `requiredFiles(entry, dtype)`, `generateOptions(entry, durationMs)` (including chunking), and `streamer` (`whisper` or `text`). The catalogue functions `selectDtype`, `requiredFiles`, `approxSizeMb` and `filesToDelete` delegate to the entry's family.

**Catalogue.** `CatalogueEntry` gains `family`, `shortLabel` (replaces the `^whisper-` regex in `shortModelLabel`) and `size: "small" | "large"` (replaces `LARGE_MODELS`; large models use the fp16 or q4 encoder on WebGPU). `engine` becomes `"local" | "web-speech"`. Each new entry pins a repo and a revision (commit SHA) and carries measured `approxSizeMb`.

**Models.**

| id | repo | family |
|---|---|---|
| `distil-small.en` | `onnx-community/distil-small.en` | distil-whisper |
| `distil-large-v3.5` | `onnx-community/distil-large-v3.5-ONNX` | distil-whisper |
| `moonshine-tiny` | `onnx-community/moonshine-tiny-ONNX` | moonshine |
| `moonshine-base` | `onnx-community/moonshine-base-ONNX` | moonshine |

`distil-whisper/distil-medium.en` is left out: it only has the older ONNX layout, with no transformers.js-ready export.

**Engine.** `WhisperEngine` becomes `LocalEngine` (`src/engines/local/`), with the worker and protocol moved alongside. The `load` message carries `family`. The worker uses `WhisperTextStreamer` for the `whisper` streamer and the generic `TextStreamer` for `text`. Everything else (single worker, fresh worker per load, exclusivity, timeouts, OOM classification, progress aggregation) is unchanged. `engine: "whisper-local"` becomes `"local"`, and a `family` field is logged.

**Compatibility.** Reading old data accepts `engine: "whisper-local"` as `local` (log entries, in-progress markers, imports). No data migration is written.

**UI.** The models panel lists local models grouped by family. Labels come from `shortLabel`. Selection, queue, runner, metrics and result rows work on `LocalVariantKey` and need renames only.

## Constraints

- transformers.js 4.3.2 is installed and already has Moonshine support. No dependency change.
- Models are fetched from HuggingFace into the Cache API, as now. No new hosting.
- Distil and Moonshine ONNX repos use the same component names (`encoder_model`, `decoder_model_merged`) as Whisper, but the builder confirms file lists against each repo's actual listing.

## Decided by the tester

- Model families approach, with the registry.
- Distil-Whisper and Moonshine first. CDLI skipped for now.

## Left to the builder (my calls, mark if changed)

- Exact dtype choice per family and backend. Default: Whisper-small rule (fp32 encoder, q4 decoder on WebGPU; q8 on WASM) for small models; the large rule for `distil-large-v3.5`. Verify each by running a clip and checking the text is sane.
- Moonshine clip length: Moonshine may not chunk like Whisper. If clips longer than its window fail or truncate, chunk in the family's `generateOptions` or in the engine, and say so in the UI. Check before relying on it.
- Pinned revisions and `approxSizeMb` values, taken from the repos at implementation time.
- Resolving the import direction so `ModelId` derives from the catalogue without a cycle with `src/types.ts`.
- Test updates. Existing tests for counts, order and file lists change (`variant.test.ts`, `catalogue.test.ts`); add per-family tests (dtype, files, generate options).
- Verification: typecheck, the test suite, and one real run per new model in the browser.
