import { describe, expect, it } from "vitest";
import { approxSizeMb, filesToDelete, getEntry, requiredFiles, selectDtype } from "../../src/models/catalogue";
import { getFamily } from "../../src/models/families";

const ID = "parakeet-tdt-0.6b-v3" as const;
const SHARED = ["nemo128.onnx", "vocab.txt", "config.json"];

describe("parakeet family", () => {
  it("registers the entry as a local replay model with a pinned repo", () => {
    const e = getEntry(ID);
    expect(e.family).toBe("parakeet");
    expect(e.engine).toBe("local");
    expect(e.mode).toBe("replay");
    expect(e.repo).toBe("istupakov/parakeet-tdt-0.6b-v3-onnx");
    expect(e.revision).toBe("8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce");
    expect(e.largeData).toBe(true);
  });

  it("limits clips to 30 s and runs on its own runtime", () => {
    const f = getFamily("parakeet");
    expect(f.maxClipMs).toBe(30000);
    expect(f.runtime).toBe("parakeet");
    expect(getFamily("whisper").runtime).toBe("transformers");
    expect(getFamily("moonshine").runtime).toBe("transformers");
  });

  it.each([true, false])("uses int8 on wasm regardless of shader-f16 (%s)", (f16) => {
    expect(selectDtype(ID, "wasm", f16)).toEqual({ encoder_model: "int8", decoder_model_merged: "int8" });
  });

  it.each([true, false])("uses fp32 on webgpu regardless of shader-f16 (%s)", (f16) => {
    expect(selectDtype(ID, "webgpu", f16)).toEqual({ encoder_model: "fp32", decoder_model_merged: "fp32" });
  });

  it("lists the int8 files for wasm", () => {
    expect(requiredFiles(ID, selectDtype(ID, "wasm", false))).toEqual([
      "encoder-model.int8.onnx",
      "decoder_joint-model.int8.onnx",
      ...SHARED,
    ]);
  });

  it("lists the fp32 graph, external weights and decoder for webgpu", () => {
    expect(requiredFiles(ID, selectDtype(ID, "webgpu", false))).toEqual([
      "encoder-model.onnx",
      "encoder-model.onnx.data",
      "decoder_joint-model.onnx",
      ...SHARED,
    ]);
  });

  it("rejects an unsupported dtype", () => {
    expect(() => requiredFiles(ID, { encoder_model: "q4", decoder_model_merged: "q4" })).toThrow("Unsupported dtype: q4");
  });

  it("estimates sizes per backend", () => {
    expect(approxSizeMb(ID, "webgpu", true)).toBe(2550);
    expect(approxSizeMb(ID, "wasm", false)).toBe(671);
  });

  it("deleting the wasm variant keeps the shared files while webgpu stays downloaded", () => {
    const wasm = selectDtype(ID, "wasm", false);
    const gpu = selectDtype(ID, "webgpu", false);
    expect(filesToDelete(ID, wasm, gpu)).toEqual(["encoder-model.int8.onnx", "decoder_joint-model.int8.onnx"]);
  });
});
