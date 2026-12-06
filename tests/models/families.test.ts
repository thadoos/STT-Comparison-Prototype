import { afterEach, describe, expect, it, vi } from "vitest";
import { approxSizeMb, CATALOGUE, filesToDelete, getEntry, requiredFiles, selectDtype } from "../../src/models/catalogue";
import { cachedState } from "../../src/models/cache";
import { getFamily } from "../../src/models/families";
import type { LocalModelId, ModelId } from "../../src/types";

const SMALL: LocalModelId[] = ["whisper-tiny.en", "whisper-base.en", "whisper-small.en"];
const LARGE: LocalModelId[] = ["whisper-medium.en", "whisper-large-v3-turbo"];
const ALL = [...SMALL, ...LARGE];

const SHARED_FILES = ["config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json"];

describe("whisper family characterisation: selectDtype", () => {
  it.each(ALL.flatMap((id) => [true, false].map((f16) => [id, f16] as const)))("%s wasm (shader-f16 %s)", (id, f16) => {
    expect(selectDtype(id, "wasm", f16)).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
  });
  it.each(SMALL.flatMap((id) => [true, false].map((f16) => [id, f16] as const)))("%s webgpu (shader-f16 %s)", (id, f16) => {
    expect(selectDtype(id, "webgpu", f16)).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
  });
  it.each(LARGE)("%s webgpu with shader-f16", (id) => {
    expect(selectDtype(id, "webgpu", true)).toEqual({ encoder_model: "fp16", decoder_model_merged: "q4" });
  });
  it.each(LARGE)("%s webgpu without shader-f16", (id) => {
    expect(selectDtype(id, "webgpu", false)).toEqual({ encoder_model: "q4", decoder_model_merged: "q4" });
  });
});

describe("whisper family characterisation: requiredFiles", () => {
  const cases: [string, Record<string, string>, string[]][] = [
    ["q8", { encoder_model: "q8", decoder_model_merged: "q8" }, ["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]],
    ["fp32/q4", { encoder_model: "fp32", decoder_model_merged: "q4" }, ["onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx"]],
    ["fp16/q4", { encoder_model: "fp16", decoder_model_merged: "q4" }, ["onnx/encoder_model_fp16.onnx", "onnx/decoder_model_merged_q4.onnx"]],
    ["q4/q4", { encoder_model: "q4", decoder_model_merged: "q4" }, ["onnx/encoder_model_q4.onnx", "onnx/decoder_model_merged_q4.onnx"]],
  ];
  for (const id of ALL) {
    for (const [name, dtype, model] of cases) {
      it(`${id} ${name}`, () => {
        const extra = id === "whisper-large-v3-turbo" && dtype.encoder_model === "fp32" ? ["onnx/encoder_model.onnx_data"] : [];
        expect(requiredFiles(id, dtype)).toEqual([...model, ...extra, ...SHARED_FILES]);
      });
    }
  }
  it("defaults missing dtype entries to fp32", () => {
    expect(requiredFiles("whisper-base.en", {})).toEqual(["onnx/encoder_model.onnx", "onnx/decoder_model_merged.onnx", ...SHARED_FILES]);
  });
  it("rejects an unsupported dtype", () => {
    expect(() => requiredFiles("whisper-base.en", { encoder_model: "int3", decoder_model_merged: "q4" })).toThrow("Unsupported dtype: int3");
  });
});

describe("whisper family characterisation: approxSizeMb", () => {
  const expected: Partial<Record<LocalModelId, { webgpu: number; wasm: number; f16: number }>> = {
    "whisper-tiny.en": { webgpu: 120, wasm: 41, f16: 120 },
    "whisper-base.en": { webgpu: 206, wasm: 77, f16: 206 },
    "whisper-small.en": { webgpu: 586, wasm: 249, f16: 586 },
    "whisper-medium.en": { webgpu: 680, wasm: 776, f16: 1085 },
    "whisper-large-v3-turbo": { webgpu: 759, wasm: 1085, f16: 1608 },
  };
  for (const id of ALL) {
    it(id, () => {
      const e = expected[id]!;
      expect(approxSizeMb(id, "wasm", true)).toBe(e.wasm);
      expect(approxSizeMb(id, "wasm", false)).toBe(e.wasm);
      expect(approxSizeMb(id, "webgpu", false)).toBe(e.webgpu);
      expect(approxSizeMb(id, "webgpu", true)).toBe(e.f16);
    });
  }
});

describe("whisper family characterisation: filesToDelete", () => {
  for (const id of ALL) {
    for (const f16 of [true, false]) {
      it(`${id} (shader-f16 ${f16})`, () => {
        const gpu = selectDtype(id, "webgpu", f16);
        const wasm = selectDtype(id, "wasm", f16);
        const keep = new Set(requiredFiles(id, wasm));
        expect(filesToDelete(id, gpu, wasm)).toEqual(requiredFiles(id, gpu).filter((x) => !keep.has(x)));
        expect(filesToDelete(id, wasm, gpu)).toEqual(requiredFiles(id, wasm).filter((x) => !new Set(requiredFiles(id, gpu)).has(x)));
        expect(filesToDelete(id, gpu, null)).toEqual(requiredFiles(id, gpu));
        expect(filesToDelete(id, gpu, wasm)).not.toContain("config.json");
      });
    }
  }
  it("turbo fp32 encoder data file is deleted with the variant", () => {
    const fp32 = { encoder_model: "fp32", decoder_model_merged: "q4" };
    expect(filesToDelete("whisper-large-v3-turbo", fp32, null)).toContain("onnx/encoder_model.onnx_data");
  });
});

function whisperGenerateOptions(id: ModelId, durationMs: number): Record<string, unknown> {
  const entry = getEntry(id);
  return getFamily(entry.family!).generateOptions(entry, durationMs);
}

describe("whisper family characterisation: generate options", () => {
  it.each(ALL)("%s short clip", (id) => {
    expect(whisperGenerateOptions(id, 5000)).toEqual({ ...getEntry(id).generate, return_timestamps: false });
  });
  it.each(ALL)("%s exactly one window", (id) => {
    expect(whisperGenerateOptions(id, 30000)).toEqual({ ...getEntry(id).generate, return_timestamps: false });
  });
  it.each(ALL)("%s long clip is chunked", (id) => {
    expect(whisperGenerateOptions(id, 45000)).toEqual({ ...getEntry(id).generate, chunk_length_s: 30, stride_length_s: 5, return_timestamps: false });
  });
  it("turbo pins language and task", () => {
    expect(whisperGenerateOptions("whisper-large-v3-turbo", 1000)).toEqual({ language: "en", task: "transcribe", return_timestamps: false });
  });
});

describe("whisper family", () => {
  const whisper = getFamily("whisper");

  it("is registered with the whisper streamer", () => {
    expect(whisper.id).toBe("whisper");
    expect(whisper.streamer).toBe("whisper");
  });
  it("tags every local catalogue entry with the whisper family, a short label and a size", () => {
    for (const e of CATALOGUE.filter((x) => x.family === "whisper")) {
      expect(e.shortLabel).toBe(e.id.replace(/^whisper-/, ""));
      expect(e.size).toBe(LARGE.includes(e.id as LocalModelId) ? "large" : "small");
    }
  });
  it("selects dtype by size, backend and shader-f16", () => {
    expect(whisper.selectDtype("small", "webgpu", false)).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
    expect(whisper.selectDtype("large", "webgpu", true)).toEqual({ encoder_model: "fp16", decoder_model_merged: "q4" });
    expect(whisper.selectDtype("large", "webgpu", false)).toEqual({ encoder_model: "q4", decoder_model_merged: "q4" });
    expect(whisper.selectDtype("large", "wasm", true)).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
  });
  it("adds the external encoder data file only for a largeData fp32 encoder", () => {
    const fp32 = { encoder_model: "fp32", decoder_model_merged: "q4" };
    expect(whisper.requiredFiles(fp32, { largeData: true })).toContain("onnx/encoder_model.onnx_data");
    expect(whisper.requiredFiles(fp32, { largeData: false })).not.toContain("onnx/encoder_model.onnx_data");
    expect(whisper.requiredFiles({ encoder_model: "fp16", decoder_model_merged: "q4" }, { largeData: true })).not.toContain("onnx/encoder_model.onnx_data");
  });
  it("derives largeData from the catalogue entry, not the model id", () => {
    expect(CATALOGUE.filter((e) => e.largeData && e.family === "whisper").map((e) => e.id)).toEqual(["whisper-large-v3-turbo"]);
  });
  it("chunks only clips longer than the 30 s window", () => {
    expect(whisper.generateOptions({}, 30000)).toEqual({ return_timestamps: false });
    expect(whisper.generateOptions({ generate: { language: "en" } }, 30001)).toEqual({
      language: "en",
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: false,
    });
  });
  it("throws for an unknown family", () => {
    expect(() => getFamily("nope" as never)).toThrow("Unknown model family: nope");
  });
});

describe("whisper family partial cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubCache(urls: string[]): void {
    const cache = {
      keys: async () => urls.map((url) => ({ url }) as Request),
      match: async () => new Response("x", { headers: { "content-length": "10" } }),
    };
    vi.stubGlobal("caches", { open: async () => cache });
  }

  const id = "whisper-base.en";
  const dtype = { encoder_model: "fp32", decoder_model_merged: "q4" };
  const urlFor = (file: string) => {
    const { repo, revision } = getEntry(id);
    return `https://huggingface.co/${repo}/resolve/${revision}/${file}`;
  };

  it("reports downloaded when every required file is cached", async () => {
    stubCache(requiredFiles(id, dtype).map(urlFor));
    expect(await cachedState(id, dtype)).toEqual({ cached: true, bytes: 10 * requiredFiles(id, dtype).length });
  });
  it("reports not downloaded when one required file is missing", async () => {
    const files = requiredFiles(id, dtype);
    for (const missing of files) {
      stubCache(files.filter((f) => f !== missing).map(urlFor));
      expect(await cachedState(id, dtype)).toEqual({ cached: false, bytes: 0 });
    }
  });
});

describe("distil-whisper family", () => {
  const distil = getFamily("distil-whisper");

  it("is registered with the whisper streamer and labelled", () => {
    expect(distil.id).toBe("distil-whisper");
    expect(distil.label).toBe("Distil-Whisper");
    expect(distil.streamer).toBe("whisper");
  });
  it("lists its two models as local, replay and in the distil family", () => {
    const ids = CATALOGUE.filter((e) => e.family === "distil-whisper").map((e) => e.id);
    expect(ids).toEqual(["distil-small.en", "distil-large-v3.5"]);
    for (const id of ids) {
      expect(getEntry(id).engine).toBe("local");
      expect(getEntry(id).mode).toBe("replay");
    }
  });
  it("uses the small rule for small.en and the large rule for large-v3.5", () => {
    expect(selectDtype("distil-small.en", "webgpu", true)).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
    expect(selectDtype("distil-small.en", "wasm", false)).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
    expect(selectDtype("distil-large-v3.5", "webgpu", true)).toEqual({ encoder_model: "fp16", decoder_model_merged: "q4" });
    expect(selectDtype("distil-large-v3.5", "webgpu", false)).toEqual({ encoder_model: "q4", decoder_model_merged: "q4" });
  });
  it("forces English transcription for the multilingual-vocabulary large-v3.5 only", () => {
    expect(getFamily("distil-whisper").generateOptions(getEntry("distil-large-v3.5"), 5000)).toEqual({
      language: "en",
      task: "transcribe",
      return_timestamps: false,
    });
    expect(getFamily("distil-whisper").generateOptions(getEntry("distil-small.en"), 5000)).toEqual({ return_timestamps: false });
  });
});

describe("moonshine family", () => {
  const moonshine = getFamily("moonshine");

  it("is registered with the plain text streamer and a clip limit", () => {
    expect(moonshine.id).toBe("moonshine");
    expect(moonshine.label).toBe("Moonshine");
    expect(moonshine.streamer).toBe("text");
    expect(moonshine.maxClipMs).toBe(60000);
  });
  it("lists tiny and base as local replay models", () => {
    const ids = CATALOGUE.filter((e) => e.family === "moonshine").map((e) => e.id);
    expect(ids).toEqual(["moonshine-tiny", "moonshine-base"]);
    for (const id of ids) {
      expect(getEntry(id).engine).toBe("local");
      expect(getEntry(id).mode).toBe("replay");
      expect(getEntry(id).shortLabel).toBe(id);
    }
  });
  it("uses the small-model dtypes and the shared file set", () => {
    expect(selectDtype("moonshine-tiny", "webgpu", true)).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
    expect(selectDtype("moonshine-base", "wasm", false)).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
    expect(requiredFiles("moonshine-tiny", selectDtype("moonshine-tiny", "wasm", false))).toEqual([
      "onnx/encoder_model_quantized.onnx",
      "onnx/decoder_model_merged_quantized.onnx",
      ...SHARED_FILES,
    ]);
  });
  it("sets no language, task, timestamps or chunking, only a token budget scaled to the clip", () => {
    const o = getFamily("moonshine").generateOptions(getEntry("moonshine-tiny"), 40000);
    expect(o).toEqual({ max_new_tokens: 260 });
  });
  it("gives very short clips a usable token budget instead of zero", () => {
    const o = moonshine.generateOptions(getEntry("moonshine-tiny"), 500);
    expect(o.max_new_tokens).toBe(8);
  });
});

