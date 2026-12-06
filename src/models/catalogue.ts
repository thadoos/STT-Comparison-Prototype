import type { LocalBackend } from "../types";
import { getFamily, type FamilyId, type ModelFamily } from "./families";

/** The shape every catalogue entry satisfies; `ModelId` is derived from the entries below. */
interface CatalogueEntryBase {
  id: string;
  label: string;
  /** Local models only: the family that decides dtype, files and generate options. */
  family?: FamilyId;
  /** Short name for chips and compact rows, without the family prefix. */
  shortLabel: string;
  /** Local models only. Large models use an fp16 or q4 encoder on WebGPU. */
  size?: "small" | "large";
  /** The fp32 encoder is stored with a separate `.onnx_data` weights file. */
  largeData?: boolean;
  engine: "local" | "web-speech";
  mode: "replay" | "live-only";
  repo?: string;
  revision?: string;
  generate?: Record<string, unknown>;
  /**
   * Approximate download per backend, matching `selectDtype`. `webgpuF16` is the WebGPU size when
   * the device has shader-f16 and the model then uses an fp16 encoder (medium and turbo only).
   */
  approxSizeMb: { webgpu: number; wasm: number; webgpuF16?: number } | null;
}

export interface CatalogueEntry extends CatalogueEntryBase {
  id: ModelId;
}

const ENTRIES = [
  {
    id: "whisper-tiny.en",
    label: "Whisper tiny.en",
    family: "whisper",
    shortLabel: "tiny.en",
    size: "small",
    engine: "local",
    mode: "replay",
    repo: "onnx-community/whisper-tiny.en",
    revision: "794207fec2761281fe63a23a94b7e9f53a4efbc1",
    approxSizeMb: { webgpu: 120, wasm: 41 },
  },
  {
    id: "whisper-base.en",
    label: "Whisper base.en",
    family: "whisper",
    shortLabel: "base.en",
    size: "small",
    engine: "local",
    mode: "replay",
    repo: "onnx-community/whisper-base.en",
    revision: "51eefc0af78b103839eda9e7e4f4186acc6517fe",
    approxSizeMb: { webgpu: 206, wasm: 77 },
  },
  {
    id: "whisper-small.en",
    label: "Whisper small.en",
    family: "whisper",
    shortLabel: "small.en",
    size: "small",
    engine: "local",
    mode: "replay",
    repo: "onnx-community/whisper-small.en",
    revision: "482fb8ba081b6e906f92efe103622316b2a0cc69",
    approxSizeMb: { webgpu: 586, wasm: 249 },
  },
  {
    id: "whisper-medium.en",
    label: "Whisper medium.en",
    family: "whisper",
    shortLabel: "medium.en",
    size: "large",
    engine: "local",
    mode: "replay",
    repo: "Xenova/whisper-medium.en",
    revision: "4fbcf6e6deb6b1af698e6925bfe00730bd4be715",
    approxSizeMb: { webgpu: 680, wasm: 776, webgpuF16: 1085 },
  },
  {
    id: "whisper-large-v3-turbo",
    label: "Whisper large-v3-turbo",
    family: "whisper",
    shortLabel: "large-v3-turbo",
    size: "large",
    largeData: true,
    engine: "local",
    mode: "replay",
    repo: "onnx-community/whisper-large-v3-turbo",
    revision: "360ebcde2559d60bb474678be3c1de9ef347d01a",
    generate: { language: "en", task: "transcribe" },
    approxSizeMb: { webgpu: 759, wasm: 1085, webgpuF16: 1608 },
  },
  {
    id: "distil-small.en",
    label: "Distil-Whisper small.en",
    family: "distil-whisper",
    shortLabel: "distil-small.en",
    size: "small",
    engine: "local",
    mode: "replay",
    repo: "onnx-community/distil-small.en",
    revision: "69be759f982d1d4c5b8a987d4140752742619bd0",
    approxSizeMb: { webgpu: 540, wasm: 175 },
  },
  {
    id: "distil-large-v3.5",
    label: "Distil-Whisper large-v3.5",
    family: "distil-whisper",
    shortLabel: "distil-large-v3.5",
    size: "large",
    largeData: true,
    engine: "local",
    mode: "replay",
    repo: "onnx-community/distil-large-v3.5-ONNX",
    revision: "d908cd7fba0fb226f14b14ad955f22797ecfe5d5",
    generate: { language: "en", task: "transcribe" },
    approxSizeMb: { webgpu: 730, wasm: 1034, webgpuF16: 1580 },
  },
  {
    id: "moonshine-tiny",
    label: "Moonshine tiny",
    family: "moonshine",
    shortLabel: "moonshine-tiny",
    size: "small",
    engine: "local",
    mode: "replay",
    repo: "onnx-community/moonshine-tiny-ONNX",
    revision: "a6da1241cd305dcd64eab1edbd615f2bb9aabb95",
    approxSizeMb: { webgpu: 79, wasm: 32 },
  },
  {
    id: "moonshine-base",
    label: "Moonshine base",
    family: "moonshine",
    shortLabel: "moonshine-base",
    size: "small",
    engine: "local",
    mode: "replay",
    repo: "onnx-community/moonshine-base-ONNX",
    revision: "b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad",
    approxSizeMb: { webgpu: 157, wasm: 67 },
  },
  {
    id: "parakeet-tdt-0.6b-v3",
    label: "Parakeet TDT 0.6B v3",
    family: "parakeet",
    shortLabel: "tdt-0.6b-v3",
    size: "large",
    largeData: true,
    engine: "local",
    mode: "replay",
    repo: "istupakov/parakeet-tdt-0.6b-v3-onnx",
    revision: "8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce",
    approxSizeMb: { webgpu: 2550, wasm: 671 },
  },
  {
    id: "web-speech",
    label: "Web Speech API",
    shortLabel: "Web Speech",
    engine: "web-speech",
    mode: "live-only",
    approxSizeMb: null,
  },
] as const satisfies readonly CatalogueEntryBase[];

/** Every model id, derived from the catalogue so adding an entry is the only step. */
export type ModelId = (typeof ENTRIES)[number]["id"];

export const CATALOGUE: readonly CatalogueEntry[] = ENTRIES;

export const MODEL_IDS: readonly ModelId[] = ENTRIES.map((e) => e.id);

export function getEntry(id: ModelId): CatalogueEntry {
  const entry = CATALOGUE.find((e) => e.id === id);
  if (!entry) throw new Error(`Unknown model: ${id}`);
  return entry;
}

/** Local models grouped by family, in catalogue order (Web Speech has no family and is left out). */
export function localFamilyGroups(): { family: ModelFamily; entries: CatalogueEntry[] }[] {
  const groups = new Map<FamilyId, { family: ModelFamily; entries: CatalogueEntry[] }>();
  for (const entry of CATALOGUE) {
    if (entry.engine !== "local" || !entry.family) continue;
    let group = groups.get(entry.family);
    if (!group) {
      group = { family: getFamily(entry.family), entries: [] };
      groups.set(entry.family, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()];
}

/** The family and size of a local model; Web Speech has neither. */
function localSpec(id: ModelId): { entry: CatalogueEntry; family: ModelFamily; size: "small" | "large" } {
  const entry = getEntry(id);
  if (!entry.family || !entry.size) throw new Error(`Model has no family: ${id}`);
  return { entry, family: getFamily(entry.family), size: entry.size };
}

export function selectDtype(id: ModelId, backend: LocalBackend, hasShaderF16: boolean): Record<string, string> {
  const { family, size } = localSpec(id);
  return family.selectDtype(size, backend, hasShaderF16);
}

export function requiredFiles(id: ModelId, dtype: Record<string, string>): string[] {
  const { entry, family } = localSpec(id);
  return family.requiredFiles(dtype, { largeData: entry.largeData === true });
}

/** Approximate download size in MB of `id` on `backend` (null for Web Speech). */
export function approxSizeMb(id: ModelId, backend: LocalBackend, hasShaderF16: boolean): number | null {
  const sizes = getEntry(id).approxSizeMb;
  if (!sizes) return null;
  if (backend === "wasm") return sizes.wasm;
  return hasShaderF16 && sizes.webgpuF16 !== undefined ? sizes.webgpuF16 : sizes.webgpu;
}

/**
 * Files to remove when deleting one variant of `id`: the files its dtype needs, except those the
 * other variant also needs while that variant stays downloaded (shared config and tokenizer files,
 * and any model file both use). Pass `keepDtype` null when the other variant is not downloaded.
 */
export function filesToDelete(id: ModelId, dtype: Record<string, string>, keepDtype: Record<string, string> | null): string[] {
  const keep = new Set(keepDtype ? requiredFiles(id, keepDtype) : []);
  return requiredFiles(id, dtype).filter((f) => !keep.has(f));
}
