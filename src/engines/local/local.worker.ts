import {
  env,
  pipeline,
  TextStreamer,
  WhisperTextStreamer,
  type AutomaticSpeechRecognitionPipeline,
  type DataType,
  type ProgressInfo,
} from "@huggingface/transformers";
import type { PreTrainedTokenizer, WhisperTokenizer } from "@huggingface/transformers";
import { getFamily } from "../../models/families";
// Self-hosted ONNX Runtime files. transformers.js imports `onnxruntime-web/webgpu`, whose bundle
// loads the asyncify variant; transformers.js would otherwise fetch these from jsDelivr.
import ortWasmMjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import {
  OOM_PATTERN,
  type DisposeRequest,
  type LoadRequest,
  type MainToWorker,
  type TranscribeRequest,
  type WorkerErrorKind,
  type WorkerToMain,
} from "./protocol";

const ctx = self as unknown as DedicatedWorkerGlobalScope;

const UNSUPPORTED_PATTERN = /WebGPU|WebAssembly|not supported/i;

let pipe: AutomaticSpeechRecognitionPipeline | null = null;
let streamerKind: "whisper" | "text" = "whisper";

env.allowLocalModels = false;
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = { mjs: ortWasmMjsUrl, wasm: ortWasmUrl };
}

function post(msg: WorkerToMain, transfer: Transferable[] = []): void {
  ctx.postMessage(msg, transfer);
}

function classify(err: unknown): { kind: WorkerErrorKind; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  if (OOM_PATTERN.test(message)) return { kind: "oom", message };
  if (UNSUPPORTED_PATTERN.test(message)) return { kind: "unsupported", message };
  return { kind: "other", message };
}

async function disposePipe(): Promise<void> {
  const current = pipe;
  pipe = null;
  if (current) await current.dispose();
}

async function load(req: LoadRequest): Promise<void> {
  await disposePipe();
  streamerKind = getFamily(req.family).streamer === "whisper" ? "whisper" : "text";
  const wasm = env.backends.onnx.wasm;
  if (wasm) wasm.numThreads = req.numThreads;
  const start = performance.now();
  pipe = await pipeline("automatic-speech-recognition", req.repo, {
    device: req.device,
    dtype: req.dtype as Record<string, DataType>,
    revision: req.revision,
    progress_callback: (info: ProgressInfo) => {
      if (info.status === "progress") {
        post({ type: "progress", reqId: req.reqId, file: info.file, loaded: info.loaded, total: info.total });
      }
    },
  });
  post({ type: "loaded", reqId: req.reqId, loadMs: performance.now() - start });
}

async function transcribe(req: TranscribeRequest): Promise<void> {
  if (!pipe) throw new Error("No model loaded");
  let soFar = "";
  const streamerOptions = {
    skip_prompt: true,
    callback_function: (piece: string) => {
      if (piece.length === 0) return;
      soFar += piece;
      const text = soFar.trim();
      if (text.length > 0) post({ type: "token", reqId: req.reqId, text });
    },
  };
  const streamer =
    streamerKind === "whisper"
      ? new WhisperTextStreamer(pipe.tokenizer as WhisperTokenizer, streamerOptions)
      : new TextStreamer(pipe.tokenizer as PreTrainedTokenizer, streamerOptions);
  const start = performance.now();
  const output = (await pipe(req.audio, { ...req.options, streamer })) as { text: string };
  const generateMs = performance.now() - start;
  post({ type: "result", reqId: req.reqId, text: output.text.trim(), generateMs });
}

async function dispose(req: DisposeRequest): Promise<void> {
  await disposePipe();
  post({ type: "disposed", reqId: req.reqId });
}

async function handle(msg: MainToWorker): Promise<void> {
  try {
    if (msg.type === "load") await load(msg);
    else if (msg.type === "transcribe") await transcribe(msg);
    else await dispose(msg);
  } catch (err) {
    post({ type: "error", reqId: msg.reqId, ...classify(err) });
  }
}

ctx.onmessage = (e: MessageEvent<MainToWorker>) => {
  void handle(e.data);
};
