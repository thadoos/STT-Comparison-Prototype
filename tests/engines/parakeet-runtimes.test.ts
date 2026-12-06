import { describe, expect, it } from "vitest";
import { ParakeetModel, type Ort } from "../../src/engines/parakeet/model";

/** A stand-in ONNX Runtime whose Tensor class is its own, like the separately bundled real ones. */
function fakeOrt(name: string, log: string[]) {
  class Tensor {
    readonly owner = name;
    constructor(
      readonly type: string,
      readonly data: ArrayLike<number | bigint>,
      readonly dims: readonly number[],
    ) {}
  }
  const session = (role: string) => ({
    async run(feeds: Record<string, Tensor>) {
      for (const [input, tensor] of Object.entries(feeds)) {
        if (!(tensor instanceof Tensor)) throw new Error(`${role} got ${input} from another runtime`);
      }
      log.push(`${role}.run on ${name}`);
      if (role === "preprocessor") return { features: new Tensor("float32", new Float32Array(1), [1, 128, 1]), features_lens: new Tensor("int64", BigInt64Array.from([1n]), [1]) };
      if (role === "encoder") return { outputs: new Tensor("float32", new Float32Array(1024), [1, 1024, 1]), encoded_lengths: new Tensor("int64", BigInt64Array.from([1n]), [1]) };
      const logits = new Float32Array(6);
      logits[0] = 10; // blank (the only token) with duration index 1
      logits[2] = 10;
      return { outputs: new Tensor("float32", logits, [1, 1, 1, 6]), output_states_1: new Tensor("float32", new Float32Array(1280), [2, 1, 640]), output_states_2: new Tensor("float32", new Float32Array(1280), [2, 1, 640]) };
    },
    async release() {},
  });
  const roles = ["preprocessor", "encoder", "decoder"];
  const InferenceSession = {
    async create(_bytes: Uint8Array, options: { executionProviders: string[] }) {
      const role = roles[log.filter((l) => l.startsWith("create")).length % 3] ?? "decoder";
      log.push(`create ${role} on ${name} with ${options.executionProviders[0]}`);
      return session(role);
    },
  };
  return { Tensor, InferenceSession } as unknown as Ort;
}

describe("ParakeetModel runtimes", () => {
  const files = { encoder: new Uint8Array(1), decoder: new Uint8Array(1), preprocessor: new Uint8Array(1), vocab: "<blk> 0\n" };

  it("builds the preprocessor and decoder on the wasm runtime and the encoder on the webgpu runtime", async () => {
    const log: string[] = [];
    const model = await ParakeetModel.create({ ort: fakeOrt("wasm", log), encoderOrt: fakeOrt("gpu", log), device: "webgpu", files });
    // The fake derives roles from creation order, so create order must be preprocessor, encoder, decoder.
    expect(log).toEqual(["create preprocessor on wasm with wasm", "create encoder on gpu with webgpu", "create decoder on wasm with wasm"]);
    expect(await model.transcribe(new Float32Array(16000))).toBe("");
    expect(log.slice(3)).toEqual(["preprocessor.run on wasm", "encoder.run on gpu", "decoder.run on wasm"]);
  });

  it("uses the wasm runtime for every session on the wasm device", async () => {
    const log: string[] = [];
    await ParakeetModel.create({ ort: fakeOrt("wasm", log), device: "wasm", files });
    expect(log).toEqual(["create preprocessor on wasm with wasm", "create encoder on wasm with wasm", "create decoder on wasm with wasm"]);
  });

  it("can run the encoder on a separate runtime on the wasm device too", async () => {
    const log: string[] = [];
    const model = await ParakeetModel.create({ ort: fakeOrt("wasm", log), encoderOrt: fakeOrt("threaded", log), device: "wasm", files });
    expect(log).toEqual(["create preprocessor on wasm with wasm", "create encoder on threaded with wasm", "create decoder on wasm with wasm"]);
    await model.transcribe(new Float32Array(16000));
    expect(log.slice(3)).toEqual(["preprocessor.run on wasm", "encoder.run on threaded", "decoder.run on wasm"]);
  });

  it("requires an encoder runtime for the webgpu device", async () => {
    await expect(ParakeetModel.create({ ort: fakeOrt("wasm", []), device: "webgpu", files })).rejects.toThrow(/encoder runtime/i);
  });
});
