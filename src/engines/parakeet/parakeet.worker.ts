import * as ort from "onnxruntime-web/wasm";
// Self-hosted ONNX Runtime files. The plain WebAssembly build runs the preprocessor and decoder
// (the preprocessor graph fails to load on the WebGPU build); the WebGPU build runs the encoder.
import ortWasmMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import gpuWasmMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import gpuWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import { CACHE_NAME } from "../../models/cache";
import { getFamily } from "../../models/families";
import { classifyError, type DisposeRequest, type LoadRequest, type MainToWorker, type TranscribeRequest, type WorkerToMain } from "../local/protocol";
import { fetchFile } from "./download";
import { ParakeetModel, type Ort } from "./model";

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const PROGRESS_INTERVAL_MS = 100;

let model: ParakeetModel | null = null;

ort.env.wasm.wasmPaths = { mjs: ortWasmMjsUrl, wasm: ortWasmUrl };

function post(msg: WorkerToMain): void {
  ctx.postMessage(msg);
}

/** The runtime that runs the encoder on either backend (the build the transformers.js worker uses). */
async function loadEncoderOrt(numThreads: number): Promise<Ort> {
  const gpu = await import("onnxruntime-web/webgpu");
  gpu.env.wasm.wasmPaths = { mjs: gpuWasmMjsUrl, wasm: gpuWasmUrl };
  gpu.env.wasm.numThreads = numThreads;
  return gpu as unknown as Ort;
}

async function disposeModel(): Promise<void> {
  const current = model;
  model = null;
  if (current) await current.dispose();
}

async function load(req: LoadRequest): Promise<void> {
  await disposeModel();
  // Session creation hangs for any thread count above one inside a worker (observed with the 652 MB
  // int8 encoder on both ONNX Runtime builds, in dev and production), so everything runs on one thread.
  ort.env.wasm.numThreads = 1;
  const encoderOrt = await loadEncoderOrt(1);
  const start = performance.now();
  const cache = await caches.open(CACHE_NAME);
  const bytes = new Map<string, Uint8Array>();
  for (const file of getFamily(req.family).requiredFiles(req.dtype, { largeData: true })) {
    let lastPost = 0;
    const url = `https://huggingface.co/${req.repo}/resolve/${req.revision}/${file}`;
    bytes.set(
      file,
      await fetchFile(cache, url, (loaded, total) => {
        const now = performance.now();
        if (loaded < total && now - lastPost < PROGRESS_INTERVAL_MS) return;
        lastPost = now;
        post({ type: "progress", reqId: req.reqId, file, loaded, total });
      }),
    );
  }
  const find = (match: (name: string) => boolean): Uint8Array => {
    for (const [name, data] of bytes) if (match(name)) return data;
    throw new Error("Missing Parakeet model file");
  };
  model = await ParakeetModel.create({
    ort: ort as unknown as Ort,
    encoderOrt,
    device: req.device,
    files: {
      encoder: find((n) => n.startsWith("encoder-model") && !n.endsWith(".data")),
      encoderData: [...bytes].find(([n]) => n.endsWith(".data"))?.[1],
      decoder: find((n) => n.startsWith("decoder_joint")),
      preprocessor: find((n) => n === "nemo128.onnx"),
      vocab: new TextDecoder().decode(find((n) => n === "vocab.txt")),
    },
  });
  post({ type: "loaded", reqId: req.reqId, loadMs: performance.now() - start });
}

async function transcribe(req: TranscribeRequest): Promise<void> {
  if (!model) throw new Error("No model loaded");
  const start = performance.now();
  const text = await model.transcribe(req.audio);
  post({ type: "result", reqId: req.reqId, text, generateMs: performance.now() - start });
}

async function dispose(req: DisposeRequest): Promise<void> {
  await disposeModel();
  post({ type: "disposed", reqId: req.reqId });
}

async function handle(msg: MainToWorker): Promise<void> {
  try {
    if (msg.type === "load") await load(msg);
    else if (msg.type === "transcribe") await transcribe(msg);
    else await dispose(msg);
  } catch (err) {
    post({ type: "error", reqId: msg.reqId, ...classifyError(err) });
  }
}

ctx.onmessage = (e: MessageEvent<MainToWorker>) => {
  void handle(e.data);
};
