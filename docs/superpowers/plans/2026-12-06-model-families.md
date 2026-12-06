# Model Families Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the hard-coded "Whisper" model notion with a model family registry, and add Distil-Whisper and Moonshine models.

**Architecture:** A registry of families (`whisper`, `distil-whisper`, `moonshine`) supplies dtype choice, required files, generate options and streamer kind per catalogue entry. One transformers.js engine and worker is parameterised by family. Whisper-named types are renamed to Local-named types first (no behaviour change), then the registry is introduced, then the engine is generalised, then models are added.

**Tech Stack:** TypeScript, Vite, Vitest, `@huggingface/transformers` 4.3.2, IndexedDB (`idb`).

**Spec:** `docs/superpowers/specs/2026-12-06-model-families-design.md`

## Global Constraints

- Variant keys stay `<model>@<backend>` (`webgpu` | `wasm`) or `web-speech`; stored clips, settings, log entries and in-progress markers must keep loading.
- Log `engine` becomes `"local"` for new entries; `"whisper-local"` must still be accepted when reading old data. A `family` field is logged on new entries.
- New ids: `distil-small.en` (`onnx-community/distil-small.en`), `distil-large-v3.5` (`onnx-community/distil-large-v3.5-ONNX`), `moonshine-tiny` (`onnx-community/moonshine-tiny-ONNX`), `moonshine-base` (`onnx-community/moonshine-base-ONNX`). `distil-medium.en` is out.
- No dependency changes. Models come from HuggingFace into the Cache API, with pinned commit revisions.
- One local engine and one worker for all families; no per-family worker copies.
- Commands: `npm test` (vitest), `npm run typecheck`. Both must pass at the end of every task.
- No em dashes in any text written. No co-author lines in commit messages. Conventional commit prefixes.

## Review Focus

- Old log entries and exports with `engine: "whisper-local"` still import, display and re-export. (Task 4)
- Old stored clips and in-progress markers holding bare model ids still migrate. (Task 3)
- Moonshine on a clip longer than 30 s and on a very short clip (under 1 s): transcribes or fails with a clear error, never hangs. (Task 6)
- A partially downloaded model (some files missing) reports as not downloaded, for every family. (Task 2)
- `moonshine@webgpu` and `distil@webgpu` are unavailable on a device without WebGPU, exactly as Whisper is today. (Task 4)
- A log or clip naming a model id this build does not know does not crash the UI or metrics. (Task 3)

---

### Task 1: Rename Whisper-named types to Local

Pure rename, no behaviour change. The engine class `WhisperEngine`, its file paths and the logged `engine` value stay as they are until Task 4.

**Files:**
- Modify: `src/types.ts`, `src/models/variant.ts`, `src/models/catalogue.ts`, `src/models/cache.ts`, `src/store/*.ts`, `src/state/store.ts`, `src/queue/*.ts`, `src/metrics/*.ts`, `src/live/session.ts`, `src/app.ts`, `src/dev/debug-hook.ts`, `src/ui/**/*.ts`, and every test that imports a renamed name.

**Interfaces:**
- Produces: `LocalModelId`, `LocalBackend`, `LOCAL_BACKENDS`, `LocalVariantKey`, `LOCAL_MODEL_IDS`, `LOCAL_VARIANT_KEYS`, `isLocalModelId`, `isLocalVariantKey`, `localVariantOf`, `LocalVariant`. Same shapes as the `Whisper*`/`WHISPER_*`/`whisper*` names they replace. `ModelId`, `VariantKey`, `variantKey()` unchanged.

- [ ] **Step 1: Rename every `WhisperModelId`, `WhisperBackend`, `WHISPER_BACKENDS`, `WhisperVariantKey`, `WHISPER_MODEL_IDS`, `WHISPER_VARIANT_KEYS`, `isWhisperModelId`, `isWhisperVariantKey`, `whisperVariantOf`, `WhisperVariant` to the Local names above across `src/` and `tests/`.** Use a repo-wide search-and-replace per identifier. Do not touch `WhisperEngine`, `WhisperTextStreamer`, `whisper.worker.ts`, `protocol.ts` message names or the string `"whisper-local"`.
- [ ] **Step 2: Run `npm run typecheck && npm test`.** Expected: both pass, same test count as before.
- [ ] **Step 3: Commit** `refactor: rename Whisper-named model types to Local`.

### Task 2: Family registry

**Files:**
- Create: `src/models/families.ts`, `tests/models/families.test.ts`
- Modify: `src/models/catalogue.ts`, `tests/models/catalogue.test.ts`

**Interfaces:**
- Consumes: `LocalBackend` from `src/types.ts`.
- Produces in `families.ts`:
  - `type FamilyId = "whisper" | "distil-whisper" | "moonshine"`
  - `interface ModelFamily { id: FamilyId; label: string; streamer: "whisper" | "text"; selectDtype(size: "small" | "large", backend: LocalBackend, hasShaderF16: boolean): Record<string, string>; requiredFiles(dtype: Record<string, string>, opts: { largeData: boolean }): string[]; generateOptions(entry: { generate?: Record<string, unknown> }, durationMs: number): Record<string, unknown> }`
  - `const FAMILIES: Record<FamilyId, ModelFamily>` and `getFamily(id: FamilyId): ModelFamily`.
- Produces in `catalogue.ts`: `CatalogueEntry` gains `family: FamilyId`, `shortLabel: string`, `size: "small" | "large"`. `selectDtype`, `requiredFiles`, `approxSizeMb`, `filesToDelete` keep their signatures and delegate to the entry's family. `LARGE_MODELS` is removed.

- [ ] **Step 1: Write characterisation tests first** in `tests/models/families.test.ts`: for each existing Whisper id and both backends, `selectDtype(id, backend, f16)` and `requiredFiles(id, dtype)` return exactly what the current `catalogue.ts` returns today (copy expected values from the existing `catalogue.test.ts` cases). Add `whisper family partial cache`: a model with one required file missing reports `cachedState` false (use the existing `cache.ts` test seams or mock `caches`).
- [ ] **Step 2: Run `npx vitest run tests/models`.** Expected: new tests fail (no `families.ts`).
- [ ] **Step 3: Implement `families.ts` with the `whisper` family only**, moving today's dtype and file logic out of `catalogue.ts`; `whisperGenerateOptions` logic from `src/engines/whisper/options.ts` becomes the family's `generateOptions` (leave `options.ts` as a thin re-export until Task 4). Set `family: "whisper"`, `shortLabel` (the current label without the `whisper-` prefix) and `size` on every existing entry; large = `whisper-medium.en` and `whisper-large-v3-turbo`. The turbo `.onnx_data` special case becomes `largeData`.
- [ ] **Step 4: Run `npm run typecheck && npm test`.** Expected: pass.
- [ ] **Step 5: Commit** `refactor: introduce model family registry for dtype, files and generate options`.

### Task 3: Derive ModelId from the catalogue

**Files:**
- Modify: `src/types.ts`, `src/models/catalogue.ts`, `src/models/variant.ts`, `tests/models/variant.test.ts`

**Interfaces:**
- Produces: `CATALOGUE` declared `as const satisfies readonly CatalogueEntry[]`; `ModelId = (typeof CATALOGUE)[number]["id"]`; `MODEL_IDS` and `LOCAL_MODEL_IDS` derived from it; `shortModelLabel(id)` returns the entry's `shortLabel` (Web Speech keeps "Web Speech"). Resolve the import direction so `types.ts` re-exports `ModelId` without an import cycle.

- [ ] **Step 1: Update tests in `tests/models/variant.test.ts`**: `shortModelLabel("whisper-tiny.en")` is `"tiny.en"` (unchanged); `LOCAL_VARIANT_KEYS` length equals `2 * (CATALOGUE.length - 1)` instead of the literal 10; add `unknown ids are ignored`: `parseVariantKey("moonshine-x@wasm")` is null, `entryVariantKey` on an unknown model does not throw (returns a key built from the entry and is dropped by `sortVariants`), and `migrateClipModels` keeps unknown ids out. Run and see them fail where behaviour is new.
- [ ] **Step 2: Implement the derivation**; keep every existing export name.
- [ ] **Step 3: Run `npm run typecheck && npm test`.** Expected: pass.
- [ ] **Step 4: Commit** `refactor: derive ModelId and variant lists from the catalogue`.

### Task 4: Generalise the engine and log fields

**Files:**
- Move: `src/engines/whisper/` to `src/engines/local/` (`whisper-engine.ts` to `local-engine.ts`, `whisper.worker.ts` to `local.worker.ts`; keep `protocol.ts`, delete `options.ts`); tests `tests/engines/whisper-engine.test.ts` to `local-engine.test.ts`, `whisper-options.test.ts` folded into `tests/models/families.test.ts`.
- Modify: `src/engines/types.ts`, `src/log/schema.ts`, `src/log/entry.ts`, `src/store/db.ts`, `src/queue/runner.ts`, `src/app.ts`, `src/ui/model-manager.ts`, `tests/log/*.test.ts`, `tests/store/db.test.ts`, `tests/queue/runner.test.ts`.

**Interfaces:**
- Produces: `class LocalEngine implements SttEngine` (same methods as `WhisperEngine`, `id = "local"`); `LoadRequest` in `protocol.ts` gains `family: FamilyId`; `LogEntry.engine: "local" | "web-speech" | "whisper-local"` (the last only readable, never written) and `LogEntry.family?: FamilyId`; helper `isLocalEngine(e: Pick<LogEntry, "engine">): boolean` true for `"local"` and `"whisper-local"`.

- [ ] **Step 1: Write failing tests**: `local-engine.test.ts` sends `family` in the `load` message and rejects an entry with no `repo` or `revision`; `entry.test.ts` writes `engine: "local"` and `family` for a local run; `export.test.ts` and `db.test.ts` read a stored entry with `engine: "whisper-local"` and treat it as local (`isLocalEngine` true) in grouping and display.
- [ ] **Step 2: Run them; confirm they fail.**
- [ ] **Step 3: Implement the move and rename**, update imports, replace every `engine === "whisper-local"` and `engine: "whisper-local"` write with `isLocalEngine` / `"local"`. In the worker, choose `WhisperTextStreamer` when `getFamily(family).streamer === "whisper"` and the generic `TextStreamer` (from `@huggingface/transformers`) otherwise; `skip_prompt` and cumulative text behave the same for both. Replace `LOAD`'s `generate` options with `getFamily(entry.family).generateOptions(entry, durationMs)` computed on the main thread, as today.
- [ ] **Step 4: Run `npm run typecheck && npm test`.** Expected: pass.
- [ ] **Step 5: Commit** `refactor: generalise whisper engine into a family-aware local engine`.

### Task 5: Distil-Whisper

**Files:**
- Modify: `src/models/families.ts`, `src/models/catalogue.ts`, `tests/models/families.test.ts`, `tests/models/catalogue.test.ts`

**Interfaces:**
- Produces: family `distil-whisper` (streamer `whisper`, generate options as Whisper, no language/task keys) and entries `distil-small.en` (size small) and `distil-large-v3.5` (size large) with `engine: "local"`, `mode: "replay"`.

- [ ] **Step 1: Fetch each repo's file listing and head commit** from `https://huggingface.co/api/models/<repo>` (siblings and `sha`), and each needed file's size from the `resolve` URL headers. Write tests in `catalogue.test.ts` asserting, per new id and backend, `requiredFiles` equals the subset of the real listing that the chosen dtype needs, and `approxSizeMb` matches the summed sizes within 5 percent. Run; expect failure (entries missing).
- [ ] **Step 2: Implement** the family and entries with pinned `revision` (the head sha) and measured `approxSizeMb {webgpu, wasm, webgpuF16?}`. Dtype: small rule for `distil-small.en`, large rule for `distil-large-v3.5` (copy the Whisper family's `selectDtype` by `size`).
- [ ] **Step 3: Run `npm run typecheck && npm test`.** Expected: pass.
- [ ] **Step 4: Commit** `feat: add Distil-Whisper small.en and large-v3.5`.

### Task 6: Moonshine

**Files:**
- Modify: `src/models/families.ts`, `src/models/catalogue.ts`, `src/engines/local/local.worker.ts`, `tests/models/families.test.ts`, `tests/models/catalogue.test.ts`

**Interfaces:**
- Produces: family `moonshine` (streamer `text`, `generateOptions` returns `{}` plus whatever chunking Step 1 shows is needed; no `language`/`task`, no `return_timestamps`) and entries `moonshine-tiny`, `moonshine-base` (size small, `mode: "replay"`).

- [ ] **Step 1: Check clip-length behaviour.** Read transformers.js 4.3.2's ASR pipeline for the `moonshine` model type (`node_modules/@huggingface/transformers/dist/transformers.web.js`, search `moonshine`): does it chunk audio, and what is the model's maximum input length? Record the finding as a comment above the family's `generateOptions`. If long clips are not chunked, implement chunking or a clear `EngineError("unsupported")` for clips over the limit, in `generateOptions`/engine, and test both a 40 s and a 0.5 s Float32Array.
- [ ] **Step 2: Write the same file-listing and size tests as Task 5 for both Moonshine repos**; run, expect failure.
- [ ] **Step 3: Implement** the family and entries (pinned revisions, measured sizes). Dtype default: small rule (fp32 encoder, q4 decoder on WebGPU; q8 on WASM) using `encoder_model` and `decoder_model_merged`.
- [ ] **Step 4: Run `npm run typecheck && npm test`.** Expected: pass.
- [ ] **Step 5: Commit** `feat: add Moonshine tiny and base`.

### Task 7: UI and docs

**Files:**
- Modify: `src/ui/panels/models-panel.ts`, `src/ui/model-select.ts`, `src/ui/result-rows.ts`, `src/ui/model-manager.ts`, `src/styles.css`, `README.md`, `docs/superpowers/specs/2026-12-05-stt-comparison-design.md`, `tests/ui/*.test.ts`

- [ ] **Step 1: Write failing UI tests**: the models panel lists entries grouped by family label (Whisper, Distil-Whisper, Moonshine) using `getFamily(entry.family).label`; `variantParts` for `moonshine-tiny@wasm` gives name `"moonshine-tiny"`, backend `"WASM"`.
- [ ] **Step 2: Implement** grouping in `models-panel.ts` (replace the `engine === "whisper-local"` filter with `isLocalEntry`), and any label fixes found by the tests.
- [ ] **Step 3: Update README and the 2026-12-05 spec** (section 7.2 now describes the family registry; models list includes the four new ones).
- [ ] **Step 4: Run `npm run typecheck && npm test`.** Expected: pass.
- [ ] **Step 5: Commit** `feat: group models by family in the UI; document families`.

### Task 8: Verify in the browser

**Files:** none (verification only).

- [ ] **Step 1: Start the dev server (`npm run dev`) and open it in the built-in browser.** For each of the four new models, on WASM (and WebGPU where the browser has it): download from the models panel, run a recorded or imported clip, confirm non-empty sensible text, a logged entry with `engine: "local"` and the right `family`, and that delete removes the files.
- [ ] **Step 2: Run a clip longer than 30 s on both Moonshine models**; confirm it transcribes or fails with a clear message.
- [ ] **Step 3: Report results, including anything that did not work.** Do not mark the task complete if any model failed to run.
