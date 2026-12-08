import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { buildEntry, WARMUP_AUDIO } from "../log/entry";
import type { DeviceInfo, LegacyBackendPreference, LogEntry } from "../log/schema";
import type { Clip, ModelId, LocalVariantKey } from "../types";

/** What the runner was doing when the marker was last written. */
export type RunPhase = "load" | "warmup" | "run";

export interface InProgress {
  sessionId: string;
  clipId: string;
  /** The run target. Absent in markers written before variants; `model` and `backend` name it there too. */
  variant?: LocalVariantKey;
  model: ModelId;
  batchId: string;
  order: number;
  clipIndex: number;
  /** The variant's backend. */
  backend: "webgpu" | "wasm";
  /** The former global backend setting; only in markers written while it existed. */
  backendPreference?: LegacyBackendPreference;
  startedAt: string;
  revision?: string;
  phase: RunPhase;
  /** Engine settings once the model is loaded; null during the load phase. */
  dtype: Record<string, string> | null;
  threads: number | null;
  crossOriginIsolated: boolean;
  /** Load attribution of the measured run (phase "run" right after a load); otherwise "none". */
  modelLoad: "cold" | "cached" | "none";
  modelLoadMs: number | null;
}

const CRASH_MESSAGES: Record<RunPhase, string> = {
  load: "Page closed or crashed while loading the model (likely out of memory)",
  warmup: "Page closed or crashed during the warm-up run (likely out of memory)",
  run: "Page closed or crashed during this run (likely out of memory)",
};

interface SttDb extends DBSchema {
  clips: { key: string; value: Clip; indexes: { sessionId: string } };
  entries: { key: number; value: LogEntry; indexes: { clipId: string } };
  meta: { key: string; value: unknown };
}

const IN_PROGRESS_KEY = "inProgress";
let dbPromise: Promise<IDBPDatabase<SttDb>> | null = null;

export function openDb(): Promise<IDBPDatabase<SttDb>> {
  dbPromise ??= openDB<SttDb>("stt-compare", 1, {
    upgrade(db) {
      db.createObjectStore("clips", { keyPath: "id" }).createIndex("sessionId", "sessionId");
      db.createObjectStore("entries", { autoIncrement: true }).createIndex("clipId", "clipId");
      db.createObjectStore("meta");
    },
  });
  return dbPromise;
}

export async function putClip(c: Clip): Promise<void> {
  await (await openDb()).put("clips", c);
}

export async function getClip(id: string): Promise<Clip | undefined> {
  return (await openDb()).get("clips", id);
}

export async function listClips(): Promise<Clip[]> {
  const clips = await (await openDb()).getAll("clips");
  return clips.sort((a, b) => a.index - b.index);
}

export async function deleteClip(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["clips", "entries"], "readwrite");
  const keys = await tx.objectStore("entries").index("clipId").getAllKeys(id);
  for (const k of keys) await tx.objectStore("entries").delete(k);
  await tx.objectStore("clips").delete(id);
  await tx.done;
}

export async function addEntry(e: LogEntry): Promise<number> {
  return (await openDb()).add("entries", e);
}

export async function putEntry(key: number, e: LogEntry): Promise<void> {
  await (await openDb()).put("entries", e, key);
}

/** Adds imported clips and their entries, all or nothing. */
export async function importResults(clips: Clip[], entries: LogEntry[]): Promise<void> {
  const tx = (await openDb()).transaction(["clips", "entries"], "readwrite");
  await Promise.all([
    ...clips.map((c) => tx.objectStore("clips").add(c)),
    ...entries.map((e) => tx.objectStore("entries").add(e)),
    tx.done,
  ]);
}

/** Every entry, oldest run first: readers take the last one as the latest, and imports add older runs. */
export async function listEntries(): Promise<{ key: number; entry: LogEntry }[]> {
  const db = await openDb();
  const tx = db.transaction("entries", "readonly");
  const out: { key: number; entry: LogEntry }[] = [];
  let cursor = await tx.store.openCursor();
  while (cursor) {
    out.push({ key: cursor.key, entry: cursor.value });
    cursor = await cursor.continue();
  }
  // The sort is stable, so equal times keep key order.
  return out.sort((a, b) => a.entry.run.timestamp.localeCompare(b.entry.run.timestamp));
}

export async function clearAll(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["clips", "entries", "meta"], "readwrite");
  await Promise.all([tx.objectStore("clips").clear(), tx.objectStore("entries").clear(), tx.objectStore("meta").clear()]);
  await tx.done;
}

export async function setInProgress(m: InProgress | null): Promise<void> {
  const db = await openDb();
  if (m === null) await db.delete("meta", IN_PROGRESS_KEY);
  else await db.put("meta", m, IN_PROGRESS_KEY);
}

export async function getInProgress(): Promise<InProgress | null> {
  const v = await (await openDb()).get("meta", IN_PROGRESS_KEY);
  return (v as InProgress | undefined) ?? null;
}

export async function recoverCrash(device: DeviceInfo): Promise<LogEntry | null> {
  const marker = await getInProgress();
  if (!marker) return null;
  const clip = await getClip(marker.clipId);
  if (!clip) {
    await setInProgress(null);
    return null;
  }
  // Markers written before the phase field existed describe a measured run.
  const phase: RunPhase = marker.phase ?? "run";
  const warmup = phase === "warmup";
  const entry = buildEntry({
    sessionId: marker.sessionId,
    clip,
    model: marker.model,
    engine: "local",
    backend: marker.backend,
    backendDetail: {
      dtype: marker.dtype ?? null,
      threads: marker.threads ?? null,
      crossOriginIsolated: marker.crossOriginIsolated ?? false,
      processing: null,
      ...(marker.backendPreference ? { backendPreference: marker.backendPreference } : {}),
    },
    mode: "replay",
    device,
    run: {
      batchId: marker.batchId,
      order: marker.order,
      clipIndex: marker.clipIndex,
      warmup,
      concurrentRecording: false,
      timestamp: marker.startedAt,
    },
    events: [],
    finalText: "",
    timings: {
      firstTextMs: null,
      processingMs: null,
      generateMs: null,
      modelLoadMs: phase === "run" ? (marker.modelLoadMs ?? null) : null,
      modelLoad: phase === "run" ? (marker.modelLoad ?? "none") : "none",
    },
    output: { interimCount: 0, revisions: 0, confidence: null, suspectEmpty: false },
    error: { kind: "crash", message: CRASH_MESSAGES[phase] },
    modelVersion: marker.revision ?? "",
    ...(warmup ? { audio: WARMUP_AUDIO, referenceText: "" } : {}),
  });
  await addEntry(entry);
  await setInProgress(null);
  return entry;
}
