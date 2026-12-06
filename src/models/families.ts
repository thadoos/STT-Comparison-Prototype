import type { LocalBackend } from "../types";

export type FamilyId = "whisper" | "distil-whisper" | "moonshine" | "parakeet";

export interface ModelFamily {
  id: FamilyId;
  label: string;
  /** Which worker runs the family: the transformers.js pipeline or the raw onnxruntime-web Parakeet worker. */
  runtime: "transformers" | "parakeet";
  /** Which transformers.js streamer reports partial text while the model decodes ("none" outside transformers.js). */
  streamer: "whisper" | "text" | "none";
  /** Longest clip the family transcribes in one pass; longer clips are rejected as unsupported. */
  maxClipMs?: number;
  /** Cap on WebAssembly threads, for runtimes that cannot use more inside a worker. */
  maxWasmThreads?: number;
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

/** Dtype choice and file layout shared by every encoder/decoder family served by transformers.js here. */
const encoderDecoder: Pick<ModelFamily, "selectDtype" | "requiredFiles"> = {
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
};

/** Whisper and Distil-Whisper share one architecture and decoding setup. */
function whisperLike(id: FamilyId, label: string): ModelFamily {
  return {
    ...encoderDecoder,
    id,
    label,
    runtime: "transformers",
    streamer: "whisper",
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

/**
 * Moonshine (transformers.js 4.3.2): the pipeline decodes the whole clip in one pass, with no
 * chunking and no language, task or timestamp options. Its own token budget (floor(seconds) * 6)
 * is zero for clips under a second, so the budget is set here. Measured in the browser on varied
 * speech (WASM): both models stay near 5 percent WER at 32 s, but at 48 s moonshine-tiny reaches
 * 35 percent and loops by 52 s. The limit is 30 s, the same window as Whisper.
 */
const MOONSHINE_TOKENS_PER_SECOND = 6.5;
const MOONSHINE_MIN_TOKENS = 8;
const moonshine: ModelFamily = {
  ...encoderDecoder,
  id: "moonshine",
  label: "Moonshine",
  runtime: "transformers",
  streamer: "text",
  maxClipMs: 30000,
  generateOptions(entry, durationMs) {
    const budget = Math.ceil((durationMs / 1000) * MOONSHINE_TOKENS_PER_SECOND);
    return { ...entry.generate, max_new_tokens: Math.max(MOONSHINE_MIN_TOKENS, budget) };
  },
};

/**
 * Parakeet TDT 0.6B v3 (istupakov ONNX export) runs on onnxruntime-web in its own worker. The
 * encoder window is about 35 s, so clips are limited to 30 s like Moonshine. WebGPU uses the fp32
 * encoder (graph plus external weights); WASM uses int8. Files sit at the repo root.
 */
const PARAKEET_SUFFIX: Record<string, string> = { fp32: "", int8: ".int8" };

function parakeetSuffix(dtype: string): string {
  const s = PARAKEET_SUFFIX[dtype];
  if (s === undefined) throw new Error(`Unsupported dtype: ${dtype}`);
  return s;
}

const parakeet: ModelFamily = {
  id: "parakeet",
  label: "Parakeet",
  runtime: "parakeet",
  streamer: "none",
  maxClipMs: 30000,
  // Creating the encoder session hangs with more than one thread inside a worker.
  maxWasmThreads: 1,
  selectDtype(_size, backend) {
    const dtype = backend === "wasm" ? "int8" : "fp32";
    return { encoder_model: dtype, decoder_model_merged: dtype };
  },
  requiredFiles(dtype) {
    const encoder = dtype.encoder_model ?? "fp32";
    const decoder = dtype.decoder_model_merged ?? "fp32";
    const files = [`encoder-model${parakeetSuffix(encoder)}.onnx`];
    if (encoder === "fp32") files.push("encoder-model.onnx.data");
    files.push(`decoder_joint-model${parakeetSuffix(decoder)}.onnx`, "nemo128.onnx", "vocab.txt", "config.json");
    return files;
  },
  generateOptions: () => ({}),
};

const whisper = whisperLike("whisper", "Whisper");
const distilWhisper = whisperLike("distil-whisper", "Distil-Whisper");

export const FAMILIES: Record<FamilyId, ModelFamily> = { whisper, "distil-whisper": distilWhisper, moonshine, parakeet };

export function getFamily(id: FamilyId): ModelFamily {
  const family = FAMILIES[id];
  if (!family) throw new Error(`Unknown model family: ${id}`);
  return family;
}
