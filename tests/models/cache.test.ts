import { afterEach, describe, expect, it, vi } from "vitest";
import { cachedState, deleteFiles } from "../../src/models/cache";

const BASE = "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce/";

/** A Cache API stand-in keyed by URL; values are the content-length headers. */
function stubCaches(entries: Record<string, string>) {
  const store = new Map(Object.entries(entries));
  const cache = {
    keys: async () => [...store.keys()].map((url) => ({ url })),
    match: async (req: { url: string }) => (store.has(req.url) ? new Response(null, { headers: { "content-length": store.get(req.url) as string } }) : undefined),
    delete: async (req: { url: string }) => store.delete(req.url),
  };
  vi.stubGlobal("caches", { open: async () => cache, delete: async () => true });
  return store;
}

afterEach(() => vi.unstubAllGlobals());

describe("model cache with large files stored in parts", () => {
  const wasm = { encoder_model: "int8", decoder_model_merged: "int8" };

  it("counts a part-stored file by its manifest size and reports the variant downloaded", async () => {
    stubCaches({
      [`${BASE}encoder-model.int8.onnx`]: "1000",
      [`${BASE}encoder-model.int8.onnx.part-0`]: "600",
      [`${BASE}encoder-model.int8.onnx.part-1`]: "400",
      [`${BASE}decoder_joint-model.int8.onnx`]: "50",
      [`${BASE}nemo128.onnx`]: "10",
      [`${BASE}vocab.txt`]: "5",
      [`${BASE}config.json`]: "1",
    });
    expect(await cachedState("parakeet-tdt-0.6b-v3", wasm)).toEqual({ cached: true, bytes: 1066 });
  });

  it("deletes a file's manifest and parts but no other file", async () => {
    const store = stubCaches({
      [`${BASE}encoder-model.onnx`]: "10",
      [`${BASE}encoder-model.onnx.part-0`]: "5",
      [`${BASE}encoder-model.onnx.data`]: "100",
      [`${BASE}encoder-model.onnx.data.part-0`]: "50",
      [`${BASE}vocab.txt`]: "5",
    });
    await deleteFiles("parakeet-tdt-0.6b-v3", ["encoder-model.onnx"]);
    expect([...store.keys()].sort()).toEqual([`${BASE}encoder-model.onnx.data`, `${BASE}encoder-model.onnx.data.part-0`, `${BASE}vocab.txt`]);
  });

  it("deletes the parts of the external weights file", async () => {
    const store = stubCaches({
      [`${BASE}encoder-model.onnx.data`]: "100",
      [`${BASE}encoder-model.onnx.data.part-0`]: "50",
      [`${BASE}encoder-model.onnx.data.part-1`]: "50",
    });
    await deleteFiles("parakeet-tdt-0.6b-v3", ["encoder-model.onnx.data"]);
    expect(store.size).toBe(0);
  });
});
