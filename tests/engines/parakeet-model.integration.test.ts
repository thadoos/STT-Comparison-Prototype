import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-web";
import { describe, expect, it } from "vitest";
import { ParakeetModel } from "../../src/engines/parakeet/model";

/**
 * Runs the real int8 model on WASM. Set PARAKEET_MODEL_DIR to a folder holding
 * encoder-model.int8.onnx, decoder_joint-model.int8.onnx, nemo128.onnx and vocab.txt
 * (from istupakov/parakeet-tdt-0.6b-v3-onnx). Skipped when it is unset.
 */
const DIR = process.env.PARAKEET_MODEL_DIR;

function read(name: string): Uint8Array {
  return new Uint8Array(readFileSync(`${DIR}/${name}`));
}

function wav16k(path: string): Float32Array {
  const bytes = readFileSync(path);
  const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
  return Float32Array.from(pcm, (v) => v / 32768);
}

describe.skipIf(!DIR)("ParakeetModel (int8, wasm)", () => {
  let model: ParakeetModel;

  it("loads", async () => {
    model = await ParakeetModel.create({
      ort,
      device: "wasm",
      files: {
        encoder: read("encoder-model.int8.onnx"),
        decoder: read("decoder_joint-model.int8.onnx"),
        preprocessor: read("nemo128.onnx"),
        vocab: readFileSync(`${DIR}/vocab.txt`, "utf8"),
      },
    });
  }, 120_000);

  it("transcribes speech", async () => {
    const text = await model.transcribe(wav16k("tests/fixtures/speech-fox.wav"));
    expect(text).toBe("The quick brown fox jumps over the lazy dog. Parakeet is a speech recognition model.");
  }, 60_000);

  it("returns an empty string for silence", async () => {
    expect(await model.transcribe(new Float32Array(16000))).toBe("");
  }, 60_000);

  it("returns an empty string for a clip too short to frame", async () => {
    expect(await model.transcribe(new Float32Array(100))).toBe("");
  }, 60_000);
});
