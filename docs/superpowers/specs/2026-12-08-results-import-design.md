# Results import/export

## Intent
Move results between local and the Vercel site (separate browser origins) so they can be viewed together.

## Goals
- Import the JSON export; export it with enough to rebuild clips without audio.
- Merge without overwriting. Importing the same file twice changes nothing.

## Non-goals
Audio, models, settings, automatic sync, marking which site a result came from.

## Approaches
1. **JSON with clip details, no audio (picked).** Small files, audio not needed. Imported clips cannot be played or re-run.
2. ZIP with audio. Lossless, but carries audio that is not wanted.
3. Backend sync. Automatic, but needs a server and sends data off the device.

## Design
- JSON export holds the clip details (everything except the audio) alongside the log entries. Older bare-array JSON files are rejected with a message to export again.
- An Import button sits next to Export. It is blocked while recording or processing.
- Imported clips show results in Compare and on the clip page. Playback and re-run are unavailable for them.
- A clip with an existing id is not replaced; its local reference text and tags win. Runs already present (same clip, model variant and run time) are skipped.
- New clips are numbered after the existing ones, keeping their relative order.
- Compare picks the latest result by run time, not insert order.
- Import never starts a run.
- ZIP and CSV export are unchanged, apart from what clips without audio require (they have no WAV to include).

## Left to the builder
File format shape, validation, messages, and how a clip without audio is represented.
