import { describe, expect, it } from "vitest";
import { approxSizeMb, CATALOGUE, filesToDelete, getEntry, localFamilyGroups, requiredFiles, selectDtype } from "../../src/models/catalogue";

describe("selectDtype", () => {
  it("uses fp32 encoder and q4 decoder for base on webgpu", () => {
    expect(selectDtype("whisper-base.en", "webgpu", false)).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
  });
  it("picks the turbo encoder by shader-f16 support", () => {
    expect(selectDtype("whisper-large-v3-turbo", "webgpu", true).encoder_model).toBe("fp16");
    expect(selectDtype("whisper-large-v3-turbo", "webgpu", false).encoder_model).toBe("q4");
    expect(selectDtype("whisper-medium.en", "webgpu", true).encoder_model).toBe("fp16");
  });
  it("uses q8 everywhere on wasm", () => {
    for (const e of CATALOGUE.filter((x) => x.engine === "local" && x.family !== "parakeet")) {
      for (const f of [true, false]) {
        expect(selectDtype(e.id, "wasm", f)).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
      }
    }
  });
});

describe("requiredFiles", () => {
  it("maps q8 to the _quantized suffix", () => {
    const files = requiredFiles("whisper-tiny.en", { encoder_model: "q8", decoder_model_merged: "q8" });
    expect(files).toContain("onnx/encoder_model_quantized.onnx");
    expect(files).toContain("onnx/decoder_model_merged_quantized.onnx");
    expect(files).toContain("config.json");
    expect(files).toContain("tokenizer_config.json");
  });
  it("maps other suffixes", () => {
    const files = requiredFiles("whisper-medium.en", { encoder_model: "fp16", decoder_model_merged: "q4" });
    expect(files).toContain("onnx/encoder_model_fp16.onnx");
    expect(files).toContain("onnx/decoder_model_merged_q4.onnx");
  });
  it("adds external data only for the turbo fp32 encoder", () => {
    const fp32 = requiredFiles("whisper-large-v3-turbo", { encoder_model: "fp32", decoder_model_merged: "q4" });
    expect(fp32).toContain("onnx/encoder_model.onnx_data");
    const fp16 = requiredFiles("whisper-large-v3-turbo", { encoder_model: "fp16", decoder_model_merged: "q4" });
    expect(fp16).not.toContain("onnx/encoder_model.onnx_data");
    const other = requiredFiles("whisper-base.en", { encoder_model: "fp32", decoder_model_merged: "q4" });
    expect(other).not.toContain("onnx/encoder_model.onnx_data");
  });
});

describe("CATALOGUE", () => {
  it("pins a 40-hex revision for every Whisper entry", () => {
    for (const e of CATALOGUE.filter((x) => x.engine === "local")) {
      expect(e.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(e.repo).toBeTruthy();
    }
  });
  it("sets turbo generate options", () => {
    expect(getEntry("whisper-large-v3-turbo").generate).toEqual({ language: "en", task: "transcribe" });
  });
  it("marks web speech as live-only without a size", () => {
    const e = getEntry("web-speech");
    expect(e.mode).toBe("live-only");
    expect(e.approxSizeMb).toBeNull();
  });
});

describe("approxSizeMb", () => {
  it("gives a size per backend, the WebGPU one following shader-f16 for large models", () => {
    expect(approxSizeMb("whisper-tiny.en", "wasm", true)).toBe(41);
    expect(approxSizeMb("whisper-tiny.en", "webgpu", true)).toBe(120);
    expect(approxSizeMb("whisper-medium.en", "webgpu", false)).toBe(680);
    expect(approxSizeMb("whisper-medium.en", "webgpu", true)).toBe(1085);
    expect(approxSizeMb("whisper-large-v3-turbo", "webgpu", true)).toBe(1608);
    expect(approxSizeMb("whisper-large-v3-turbo", "wasm", true)).toBe(1085);
    expect(approxSizeMb("web-speech", "wasm", false)).toBeNull();
  });
});

describe("filesToDelete", () => {
  const wasm = { encoder_model: "q8", decoder_model_merged: "q8" };
  const gpu = { encoder_model: "fp32", decoder_model_merged: "q4" };
  it("keeps the files the other variant needs", () => {
    expect(filesToDelete("whisper-base.en", gpu, wasm)).toEqual(["onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx"]);
  });
  it("deletes every file of the variant when nothing else needs them", () => {
    expect(filesToDelete("whisper-base.en", gpu, null)).toEqual(requiredFiles("whisper-base.en", gpu));
  });
});

describe("localFamilyGroups", () => {
  it("groups local models by family in catalogue order and leaves out Web Speech", () => {
    const groups = localFamilyGroups();
    expect(groups.map((g) => g.family.label)).toEqual(["Whisper", "Distil-Whisper", "Moonshine", "Parakeet"]);
    expect(groups.map((g) => g.entries.map((e) => e.id))).toEqual([
      ["whisper-tiny.en", "whisper-base.en", "whisper-small.en", "whisper-medium.en", "whisper-large-v3-turbo"],
      ["distil-small.en", "distil-large-v3.5"],
      ["moonshine-tiny", "moonshine-base"],
      ["parakeet-tdt-0.6b-v3"],
    ]);
  });
});

