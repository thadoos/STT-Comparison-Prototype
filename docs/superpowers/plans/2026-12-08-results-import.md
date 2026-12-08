# Results Import/Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task, natively in the main session. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move results between browser origins via a JSON export that holds clips (without audio) and log entries, and a matching import.

**Architecture:** `Clip.wav` becomes nullable. `src/log/import.ts` holds pure parsing and merge planning, `src/store/db.ts` writes the result in one transaction, `src/ui/import-flow.ts` handles the file picker and messages. `db.listEntries` returns run-time order, so every "latest result" reader is correct without changes.

**Tech Stack:** TypeScript, Vite, idb, Vitest (node environment, `fake-indexeddb`).

**Spec:** `docs/superpowers/specs/2026-12-08-results-import-design.md`

## Global Constraints

- No audio, models or settings in the JSON file. No new dependencies.
- Merge never overwrites. Importing the same file twice changes nothing.
- Import never starts a run and is blocked while recording, processing or live.
- ZIP and CSV output stay as they are (the ZIP's `log.json` stays a bare array).
- Verify with `npm test` and `npm run build`. No new branch. No co-author line in commits.

## Review Focus

- Wrong file picked (CSV, ZIP, old bare-array JSON, unrelated JSON): clear message, nothing written (Task 2).
- One broken record in an otherwise good file: whole file rejected, no partial import (Task 2).
- Importing the same file again: nothing added (Task 2).
- Importing a file exported from this same site, or round-tripped through another: no duplicates (Task 2).
- Deleting an imported clip then importing again: it comes back (Task 3).

---

### Task 1: Clips without audio

**Files:**
- Modify: `src/types.ts`, `src/queue/runner.ts`, `src/log/export.ts`, `src/ui/clip-actions.ts`, `src/ui/clip-list.ts`, `src/ui/queue-list.ts`
- Test: `tests/queue/runner.test.ts`, `tests/log/export.test.ts`

**Interfaces:**
- Produces: `Clip.wav: Blob | null` (`null` means imported, no audio).

- [ ] **Step 1: Write failing tests** using each file's existing fixtures:
  - runner: `ignores a clip with no audio` - after `enqueue({ ...clip, wav: null }, variants)`, no run is queued for that clip id.
  - export: `leaves clips without audio out of the ZIP` - `buildZip` with one clip with audio and one with `wav: null` resolves, and `unzipSync` shows exactly one `audio/` file.
- [ ] **Step 2:** `npm test` - both new tests fail.
- [ ] **Step 3: Implement.** Change the type. `QueueRunner.enqueue` returns early when `clip.wav === null`. `buildZip` skips those clips. Fix every other error `npm run typecheck` reports with a null guard (`measuredRun`, `play`).
- [ ] **Step 4: UI.** In `clip-list.ts` and `queue-list.ts`, do not render Play or Re-run for such clips; show the muted text `Imported, no audio` instead. `rerunMany` drops them before queuing and, if none remain, announces `Imported clips have no audio to run.`
- [ ] **Step 5:** `npm test` and `npm run build` pass.
- [ ] **Step 6:** Commit `feat: support clips without audio` (include the spec and this plan).

### Task 2: Results file format, parsing and merge

**Files:**
- Create: `src/log/import.ts`, `tests/log/import.test.ts`
- Modify: `src/log/export.ts`, `src/ui/export-dialog.ts`, `tests/log/export.test.ts`

**Interfaces:**
- Produces, in `export.ts`:
  - `type ClipRecord = Omit<Clip, "wav">`
  - `interface ResultsFile { format: "stt-compare-results"; version: 1; clips: ClipRecord[]; entries: LogEntry[] }`
  - `toResultsJson(clips: Clip[], entries: LogEntry[]): string` - drops `wav`, applies `withWerPunct` to entries.
- Produces, in `import.ts`:
  - `parseResults(text: string): ResultsFile` - throws `Error` with a user-facing message.
  - `planImport(file: ResultsFile, clips: Clip[], entries: LogEntry[], legacy: LocalBackend): { clips: Clip[]; entries: LogEntry[] }` - only what is new.

- [ ] **Step 1: Write failing tests** (`makeClip`/`entryFor` as in `tests/store/db.test.ts`):
  - `round-trips without audio`: `parseResults(toResultsJson([clip], [entry]))` has the clip with no `wav` key and the entry.
  - `rejects other files`: `"a,b"`, `"[]"`, `"{}"`, and `version: 2` each throw `This is not a results file. Use Export, then JSON, to make one.`
  - `rejects a broken record`: one clip without `stats`, or one entry without `run`, throws `The results file is damaged.`
  - `numbers new clips after existing ones`: existing index 4, file indexes 1 and 3 become 5 and 6, `wav === null`.
  - `keeps only models that have results`: clip `models` of two variants with an entry for one keeps that one.
  - `adds nothing the second time`: planning again with the first plan merged in gives two empty arrays. Same for a file made from the existing data.
  - `adds new runs to an existing clip with local labels`: the added entry has the local clip's `referenceText` and `tags`, and `audio.file === clipFileName(localClip)`; the clip is not returned.
  - `clears the file name for imported clips`: `audio.file === ""`.
  - `skips entries with no clip`.
- [ ] **Step 2:** `npm test` - fail (module missing).
- [ ] **Step 3: Implement.**
  - `parseResults`: check `format` and `version`; then every clip (`id`, `sessionId`, `createdAt`, `referenceText` strings; `index` number; `stats`, `capture` objects; `models` array; `isValidTags(tags)`) and every entry (`schemaVersion === 1`; `clipId`, `model`, `backend`, `finalText`, `run.timestamp` strings; `run.warmup` boolean; `events` array; `device`, `audio`, `timings`, `output`, `accuracy`, `tags`, `backendDetail`, `versions` objects).
  - `planImport`: clips match by `id`. Runs match by `clipId`, `model`, `backend`, `run.timestamp`, `run.warmup`, also deduplicated within the file. New clips are sorted by file `index`. Model filtering uses `entryVariantKey(entry, legacy)`. Every added entry goes through `syncWithClip(entry, target)`, gets `audio.file` set to `""` if it was empty or `target.wav === null`, else `clipFileName(target)`, and the result is sorted by `run.timestamp`.
- [ ] **Step 4:** JSON export in `export-dialog.ts` uses `toResultsJson(store.get().clips, entries)` (store clips have migrated `models`). Dialog copy:
  - Intro: `Exports stay on this device. Nothing is uploaded. Files contain your transcripts, and the ZIP also your voice recordings.`
  - `JSON: clips and results without audio. Import it on another site.`
- [ ] **Step 5:** `npm test` and `npm run build` pass.
- [ ] **Step 6:** Commit `feat: export results as an importable JSON file`.

### Task 3: Import button, storage and run-time order

**Files:**
- Create: `src/ui/import-flow.ts`
- Modify: `src/store/db.ts`, `src/app.ts` (utility nav, next to `exportButton`), `README.md` (Features, Privacy, layout), `docs/requirements.md:54`
- Test: `tests/store/db.test.ts`

**Interfaces:**
- Consumes: `parseResults`, `planImport` from Task 2.
- Produces: `db.importResults(clips: Clip[], entries: LogEntry[]): Promise<void>`; `openImport(store: Store<AppState>, announce: (message: string) => void): void`.

- [ ] **Step 1: Write failing tests:**
  - `lists entries by run time`: add timestamp `2026-02-02T00:00:00.000Z` then `2026-01-01T00:00:00.000Z`; `listEntries` returns January first.
  - `imports clips and entries together`: both are readable afterwards.
  - `restores a deleted imported clip`: import, `deleteClip`, plan against current data, import again; one clip, same entries.
- [ ] **Step 2:** `npm test` - fail.
- [ ] **Step 3: Implement.** `listEntries` sorts by `run.timestamp` (stable, so equal times keep key order). `importResults` writes in one `readwrite` transaction over `clips` and `entries`.
- [ ] **Step 4: `openImport`.** Blocked when `recording || queueRunning || liveActive`, with `Import is available when recording and processing have finished.` Otherwise open a file input (`accept=".json,application/json"`), check the block again, then parse, plan against `store.get()` (legacy backend as `app.ts` `legacyOf`), write, and `store.set` with the new clips appended and `entries: await db.listEntries()`. Report through `announce` and a `choiceDialog("Import", ..., [], "Close")`:
  - `Imported N clips and M results.` (singular where 1)
  - `Nothing new to import.`
  - `Import failed. <error message>`
- [ ] **Step 5:** Add `navButton("Import", ...)` after Export. Update the docs.
- [ ] **Step 6:** `npm test` and `npm run build` pass.
- [ ] **Step 7: Browser check** with `npm run dev`: record a clip and run one model, export JSON, Clear all, import. Compare shows the result, the clip shows `Imported, no audio`, "Process clips" stays disabled, a second import reports nothing new, a CSV is rejected.
- [ ] **Step 8:** Commit `feat: import results from a JSON file`.
