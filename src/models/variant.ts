import type { LogEntry } from "../log/schema";
import {
  MODEL_IDS,
  LOCAL_BACKENDS,
  type ModelId,
  type VariantKey,
  type LocalBackend,
  type LocalModelId,
  type LocalVariantKey,
} from "../types";

/**
 * Run targets ("variants"): a local model on one backend, or Web Speech. The string key is
 * `<model>@<backend>` for local models (for example `whisper-tiny.en@wasm`) and `web-speech` for Web Speech.
 */
export interface LocalVariant {
  model: LocalModelId;
  backend: LocalBackend;
}
export type Variant = LocalVariant | { model: "web-speech"; backend: null };

export const LOCAL_MODEL_IDS: readonly LocalModelId[] = MODEL_IDS.filter((m): m is LocalModelId => m !== "web-speech");

/** Every local variant in display order: catalogue order, WebGPU before WASM. */
export const LOCAL_VARIANT_KEYS: readonly LocalVariantKey[] = LOCAL_MODEL_IDS.flatMap((m) =>
  LOCAL_BACKENDS.map((b) => variantKey(m, b)),
);

/** Every run target in display order. */
export const VARIANT_KEYS: readonly VariantKey[] = [...LOCAL_VARIANT_KEYS, "web-speech"];

export const BACKEND_LABELS: Record<LocalBackend, string> = { webgpu: "WebGPU", wasm: "WASM" };

export function variantKey(model: LocalModelId, backend: LocalBackend): LocalVariantKey {
  return `${model}@${backend}`;
}

export function isLocalModelId(v: unknown): v is LocalModelId {
  return (LOCAL_MODEL_IDS as readonly unknown[]).includes(v);
}

export function isVariantKey(v: unknown): v is VariantKey {
  return (VARIANT_KEYS as readonly unknown[]).includes(v);
}

export function isLocalVariantKey(v: unknown): v is LocalVariantKey {
  return (LOCAL_VARIANT_KEYS as readonly unknown[]).includes(v);
}

/** The variant a key names, or null for anything that is not a valid key (bare model ids included). */
export function parseVariantKey(v: unknown): Variant | null {
  if (v === "web-speech") return { model: "web-speech", backend: null };
  if (!isLocalVariantKey(v)) return null;
  const at = v.lastIndexOf("@");
  return { model: v.slice(0, at) as LocalModelId, backend: v.slice(at + 1) as LocalBackend };
}

export function variantOf(key: VariantKey): Variant {
  const v = parseVariantKey(key);
  if (!v) throw new Error(`Unknown variant: ${String(key)}`);
  return v;
}

export function localVariantOf(key: LocalVariantKey): LocalVariant {
  const v = variantOf(key);
  if (v.backend === null) throw new Error(`Not a Whisper variant: ${key}`);
  return v;
}

export function modelOf(key: VariantKey): ModelId {
  return variantOf(key).model;
}

/** "tiny.en", "large-v3-turbo", "Web Speech". */
export function shortModelLabel(id: ModelId): string {
  if (id === "web-speech") return "Web Speech";
  return id.replace(/^whisper-/, "");
}

/** Short model name and backend tag (null for Web Speech), for chips and compact rows. */
export function variantParts(key: VariantKey): { name: string; backend: string | null } {
  const v = variantOf(key);
  return { name: shortModelLabel(v.model), backend: v.backend === null ? null : BACKEND_LABELS[v.backend] };
}

/** "tiny.en WebGPU", "Web Speech": for accessible names and announcements. */
export function variantShortLabel(key: VariantKey): string {
  const p = variantParts(key);
  return p.backend ? `${p.name} ${p.backend}` : p.name;
}

/** Unique keys in display order. */
export function sortVariants(keys: Iterable<VariantKey>): VariantKey[] {
  const set = new Set(keys);
  return VARIANT_KEYS.filter((k) => set.has(k));
}

/**
 * The variant a log entry belongs to. Whisper entries carry their backend; older entries for runs
 * that never loaded a model have backend "n/a" and are assigned to `legacy`, the backend the
 * device used before backends were chosen per variant.
 */
export function entryVariantKey(e: Pick<LogEntry, "model" | "backend">, legacy: LocalBackend): VariantKey {
  if (e.model === "web-speech") return "web-speech";
  return variantKey(e.model, e.backend === "n/a" ? legacy : e.backend);
}

export interface VariantAvailability {
  cached: boolean;
  downloading: number | null;
}

/**
 * Variants that can be chosen for a run: downloaded Whisper variants on an available backend
 * (not mid-download), then Web Speech where supported.
 */
export function selectableVariants(
  states: Partial<Record<LocalVariantKey, VariantAvailability>>,
  opts: { webgpu: boolean; webSpeech: boolean },
): VariantKey[] {
  const out: VariantKey[] = LOCAL_VARIANT_KEYS.filter((k) => {
    const st = states[k];
    if (!st?.cached || st.downloading !== null) return false;
    return opts.webgpu || !k.endsWith("@webgpu");
  });
  if (opts.webSpeech) out.push("web-speech");
  return out;
}

/**
 * The selection to keep: valid keys plus stored bare model ids (settings saved before variants)
 * mapped to `legacyBackend`, restricted to `selectable` and put in display order. Nothing is
 * selected by default.
 */
export function cleanSelection(
  selected: readonly VariantKey[],
  legacy: readonly ModelId[],
  legacyBackend: LocalBackend,
  selectable: readonly VariantKey[],
): VariantKey[] {
  const wanted = new Set<VariantKey>(selected);
  for (const m of legacy) wanted.add(m === "web-speech" ? m : variantKey(m, legacyBackend));
  return selectable.filter((k) => wanted.has(k));
}

/**
 * Converts a stored clip's models to variant keys. Valid keys are kept. A bare model id (clips
 * stored before variants) becomes the variant its log entries ran on (`entryBackends`), else the
 * one on `legacyBackend`. Download state is not considered, so earlier queues and results still show.
 */
export function migrateClipModels(
  models: readonly unknown[],
  legacyBackend: LocalBackend,
  entryBackends: ReadonlyMap<ModelId, LocalBackend> = new Map(),
): VariantKey[] {
  const out: VariantKey[] = [];
  for (const m of models) {
    if (isVariantKey(m)) out.push(m);
    else if (isLocalModelId(m)) out.push(variantKey(m, entryBackends.get(m) ?? legacyBackend));
  }
  return sortVariants(out);
}

/** Clip id to model to the backend of its latest Whisper entry that names one. */
export function latestEntryBackends(
  entries: readonly Pick<LogEntry, "clipId" | "model" | "backend">[],
): Map<string, Map<ModelId, LocalBackend>> {
  const out = new Map<string, Map<ModelId, LocalBackend>>();
  for (const e of entries) {
    if (e.model === "web-speech" || e.backend === "n/a") continue;
    let byModel = out.get(e.clipId);
    if (!byModel) {
      byModel = new Map();
      out.set(e.clipId, byModel);
    }
    byModel.set(e.model, e.backend);
  }
  return out;
}
