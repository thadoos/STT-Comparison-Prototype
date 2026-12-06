import type { ModelId, WhisperBackend } from "../types";

export interface CatalogueEntry {
  id: ModelId;
  label: string;
  engine: "whisper-local" | "web-speech";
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

export const CATALOGUE: CatalogueEntry[] = [
  {
    id: "whisper-tiny.en",
    label: "Whisper tiny.en",
    engine: "whisper-local",
    mode: "replay",
    repo: "onnx-community/whisper-tiny.en",
    revision: "794207fec2761281fe63a23a94b7e9f53a4efbc1",
    approxSizeMb: { webgpu: 120, wasm: 41 },
  },
  {
    id: "whisper-base.en",
    label: "Whisper base.en",
    engine: "whisper-local",
    mode: "replay",
    repo: "onnx-community/whisper-base.en",
    revision: "51eefc0af78b103839eda9e7e4f4186acc6517fe",
    approxSizeMb: { webgpu: 206, wasm: 77 },
  },
  {
    id: "whisper-small.en",
    label: "Whisper small.en",
    engine: "whisper-local",
    mode: "replay",
    repo: "onnx-community/whisper-small.en",
    revision: "482fb8ba081b6e906f92efe103622316b2a0cc69",
    approxSizeMb: { webgpu: 586, wasm: 249 },
  },
  {
    id: "whisper-medium.en",
    label: "Whisper medium.en",
    engine: "whisper-local",
    mode: "replay",
    repo: "Xenova/whisper-medium.en",
    revision: "4fbcf6e6deb6b1af698e6925bfe00730bd4be715",
    approxSizeMb: { webgpu: 680, wasm: 776, webgpuF16: 1085 },
  },
  {
    id: "whisper-large-v3-turbo",
    label: "Whisper large-v3-turbo",
    engine: "whisper-local",
    mode: "replay",
    repo: "onnx-community/whisper-large-v3-turbo",
    revision: "360ebcde2559d60bb474678be3c1de9ef347d01a",
    generate: { language: "en", task: "transcribe" },
    approxSizeMb: { webgpu: 759, wasm: 1085, webgpuF16: 1608 },
  },
  {
    id: "web-speech",
    label: "Web Speech API",
    engine: "web-speech",
    mode: "live-only",
    approxSizeMb: null,
  },
];

export function getEntry(id: ModelId): CatalogueEntry {
  const entry = CATALOGUE.find((e) => e.id === id);
  if (!entry) throw new Error(`Unknown model: ${id}`);
  return entry;
}

const LARGE_MODELS: readonly ModelId[] = ["whisper-medium.en", "whisper-large-v3-turbo"];

export function selectDtype(id: ModelId, backend: WhisperBackend, hasShaderF16: boolean): Record<string, string> {
  if (backend === "wasm") return { encoder_model: "q8", decoder_model_merged: "q8" };
  if (LARGE_MODELS.includes(id)) {
    return { encoder_model: hasShaderF16 ? "fp16" : "q4", decoder_model_merged: "q4" };
  }
  return { encoder_model: "fp32", decoder_model_merged: "q4" };
}

/** Matches transformers.js DEFAULT_DTYPE_SUFFIX_MAPPING. */
const DTYPE_SUFFIX: Record<string, string> = {
  fp32: "",
  fp16: "_fp16",
  q4: "_q4",
  q4f16: "_q4f16",
  q8: "_quantized",
};

function suffix(dtype: string): string {
  const s = DTYPE_SUFFIX[dtype];
  if (s === undefined) throw new Error(`Unsupported dtype: ${dtype}`);
  return s;
}

export function requiredFiles(id: ModelId, dtype: Record<string, string>): string[] {
  const encoder = dtype.encoder_model ?? "fp32";
  const decoder = dtype.decoder_model_merged ?? "fp32";
  const files = [
    `onnx/encoder_model${suffix(encoder)}.onnx`,
    `onnx/decoder_model_merged${suffix(decoder)}.onnx`,
  ];
  if (id === "whisper-large-v3-turbo" && encoder === "fp32") files.push("onnx/encoder_model.onnx_data");
  files.push("config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json");
  return files;
}

/** Approximate download size in MB of `id` on `backend` (null for Web Speech). */
export function approxSizeMb(id: ModelId, backend: WhisperBackend, hasShaderF16: boolean): number | null {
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
