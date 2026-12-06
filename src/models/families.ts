import type { LocalBackend } from "../types";

export type FamilyId = "whisper" | "distil-whisper";

export interface ModelFamily {
  id: FamilyId;
  label: string;
  /** Which transformers.js streamer reports partial text while the model decodes. */
  streamer: "whisper" | "text";
  selectDtype(size: "small" | "large", backend: LocalBackend, hasShaderF16: boolean): Record<string, string>;
  /** `largeData` marks an fp32 encoder stored with a separate `.onnx_data` weights file. */
  requiredFiles(dtype: Record<string, string>, opts: { largeData: boolean }): string[];
  generateOptions(entry: { generate?: Record<string, unknown> }, durationMs: number): Record<string, unknown>;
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

/** Whisper's native window. Longer clips are chunked so the whole clip is transcribed. */
const WHISPER_WINDOW_MS = 30000;

/** Whisper and Distil-Whisper share one architecture, file layout and decoding setup. */
function whisperLike(id: FamilyId, label: string): ModelFamily {
  return {
    id,
    label,
    streamer: "whisper",
    selectDtype(size, backend, hasShaderF16) {
      if (backend === "wasm") return { encoder_model: "q8", decoder_model_merged: "q8" };
      if (size === "large") {
        return { encoder_model: hasShaderF16 ? "fp16" : "q4", decoder_model_merged: "q4" };
      }
      return { encoder_model: "fp32", decoder_model_merged: "q4" };
    },
    requiredFiles(dtype, opts) {
      const encoder = dtype.encoder_model ?? "fp32";
      const decoder = dtype.decoder_model_merged ?? "fp32";
      const files = [
        `onnx/encoder_model${suffix(encoder)}.onnx`,
        `onnx/decoder_model_merged${suffix(decoder)}.onnx`,
      ];
      if (opts.largeData && encoder === "fp32") files.push("onnx/encoder_model.onnx_data");
      files.push("config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json");
      return files;
    },
    generateOptions(entry, durationMs) {
      const options: Record<string, unknown> = { ...entry.generate };
      if (durationMs > WHISPER_WINDOW_MS) {
        options.chunk_length_s = 30;
        options.stride_length_s = 5;
      }
      options.return_timestamps = false;
      return options;
    },
  };
}

const whisper = whisperLike("whisper", "Whisper");
const distilWhisper = whisperLike("distil-whisper", "Distil-Whisper");

export const FAMILIES: Record<FamilyId, ModelFamily> = { whisper, "distil-whisper": distilWhisper };

export function getFamily(id: FamilyId): ModelFamily {
  const family = FAMILIES[id];
  if (!family) throw new Error(`Unknown model family: ${id}`);
  return family;
}
