import { entryVariantKey } from "../models/variant";
import type { Clip, LocalBackend } from "../types";
import { clipFileName, syncWithClip } from "./entry";
import type { ClipRecord, ResultsFile } from "./export";
import { isValidTags, type LogEntry } from "./schema";

const NOT_RESULTS = "This is not a results file. Use Export, then JSON, to make one.";
const DAMAGED = "The results file is damaged.";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const allStrings = (o: Obj, keys: string[]): boolean => keys.every((k) => typeof o[k] === "string");
const allObjects = (o: Obj, keys: string[]): boolean => keys.every((k) => isObj(o[k]));

function isClipRecord(c: unknown): c is ClipRecord {
  return (
    isObj(c) &&
    allStrings(c, ["id", "sessionId", "createdAt", "referenceText"]) &&
    typeof c.index === "number" &&
    allObjects(c, ["stats", "capture"]) &&
    Array.isArray(c.models) &&
    c.models.every((m) => typeof m === "string") &&
    isValidTags(c.tags)
  );
}

function isEntry(e: unknown): e is LogEntry {
  return (
    isObj(e) &&
    e.schemaVersion === 1 &&
    allStrings(e, ["clipId", "model", "backend", "finalText"]) &&
    allObjects(e, ["run", "device", "audio", "timings", "output", "accuracy", "tags", "backendDetail", "versions"]) &&
    allStrings(e.run as Obj, ["timestamp"]) &&
    typeof (e.run as Obj).warmup === "boolean" &&
    Array.isArray(e.events) &&
    (e.error === null || isObj(e.error))
  );
}

/** Reads a results file made by the JSON export. Rejects the whole file if any record is unusable. */
export function parseResults(text: string): ResultsFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(NOT_RESULTS);
  }
  if (!isObj(data) || data.format !== "stt-compare-results" || data.version !== 1) throw new Error(NOT_RESULTS);
  const { clips, entries } = data;
  if (!Array.isArray(clips) || !Array.isArray(entries) || !clips.every(isClipRecord) || !entries.every(isEntry)) {
    throw new Error(DAMAGED);
  }
  return { format: "stt-compare-results", version: 1, clips, entries };
}

/** Identifies one run across sites: entry keys differ between databases. */
const runKey = (e: LogEntry): string => JSON.stringify([e.clipId, e.model, e.backend, e.run.timestamp, e.run.warmup]);

/**
 * What `file` adds to the stored clips and entries. Existing clips are never replaced, and runs
 * added to them take their reference text and tags.
 */
export function planImport(
  file: ResultsFile,
  clips: Clip[],
  entries: LogEntry[],
  /** Backend for older local-model entries that name none (see `entryVariantKey`). */
  legacy: LocalBackend,
): { clips: Clip[]; entries: LogEntry[] } {
  const byId = new Map(clips.map((c) => [c.id, c]));
  let index = clips.reduce((max, c) => Math.max(max, c.index), 0);
  const added: Clip[] = [];
  for (const record of [...file.clips].sort((a, b) => a.index - b.index)) {
    if (byId.has(record.id)) continue;
    const ran = new Set(
      file.entries.filter((e) => e.clipId === record.id && !e.run.warmup).map((e) => entryVariantKey(e, legacy)),
    );
    // Models without a result would wait forever: there is no audio to run them on.
    const clip: Clip = { ...record, index: ++index, wav: null, models: record.models.filter((m) => ran.has(m)) };
    byId.set(clip.id, clip);
    added.push(clip);
  }

  const seen = new Set(entries.map(runKey));
  const fresh: LogEntry[] = [];
  for (const entry of file.entries) {
    const clip = byId.get(entry.clipId);
    const key = runKey(entry);
    if (!clip || seen.has(key)) continue;
    seen.add(key);
    const synced = syncWithClip(entry, clip);
    const name = synced.audio.file === "" || clip.wav === null ? "" : clipFileName(clip);
    fresh.push({ ...synced, audio: { ...synced.audio, file: name } });
  }
  fresh.sort((a, b) => a.run.timestamp.localeCompare(b.run.timestamp));
  return { clips: added, entries: fresh };
}
