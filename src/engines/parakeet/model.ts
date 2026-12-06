import type * as OrtNamespace from "onnxruntime-web";
import { greedyTdt, type TdtStep } from "./tdt-decode";
import { detokenize, parseVocab } from "./vocab";

export type Ort = typeof OrtNamespace;

/** Shortest clip that yields at least one mel frame (a 25 ms window at 16 kHz). */
const MIN_SAMPLES = 400;
const ENCODER_DIM = 1024;
const STATE_SIZE = 2 * 640;

export interface ParakeetFiles {
  encoder: Uint8Array;
  /** External weights of the fp32 encoder (`encoder-model.onnx.data`). */
  encoderData?: Uint8Array;
  decoder: Uint8Array;
  preprocessor: Uint8Array;
  vocab: string;
}

export interface ParakeetInit {
  /**
   * The plain WebAssembly runtime. It runs the mel preprocessor and the per-step decoder (the
   * preprocessor graph does not load on the WebGPU build). It is also the encoder's runtime unless
   * `encoderOrt` is given.
   */
  ort: Ort;
  /**
   * The runtime for the encoder: the WebGPU build, which also runs WebAssembly with threads inside
   * a worker (the plain build hangs there). Required for the webgpu device.
   */
  encoderOrt?: Ort;
  /** Where the encoder runs. */
  device: "webgpu" | "wasm";
  files: ParakeetFiles;
}

type States = [OrtNamespace.Tensor, OrtNamespace.Tensor];

/** Parakeet TDT 0.6B v3 on onnxruntime-web: mel preprocessor, FastConformer encoder, TDT decoder. */
export class ParakeetModel {
  private constructor(
    private readonly ort: Ort,
    private readonly encoderOrt: Ort,
    private readonly preprocessor: OrtNamespace.InferenceSession,
    private readonly encoder: OrtNamespace.InferenceSession,
    private readonly decoder: OrtNamespace.InferenceSession,
    private readonly vocab: string[],
  ) {}

  static async create({ ort, encoderOrt: encoderRuntime, device, files }: ParakeetInit): Promise<ParakeetModel> {
    if (device === "webgpu" && !encoderRuntime) throw new Error("An encoder runtime is required for the webgpu device");
    const encoderOrt = encoderRuntime ?? ort;
    const wasm: OrtNamespace.InferenceSession.SessionOptions = { executionProviders: ["wasm"] };
    const encoderOptions: OrtNamespace.InferenceSession.SessionOptions = {
      executionProviders: [device],
      ...(files.encoderData ? { externalData: [{ path: "encoder-model.onnx.data", data: files.encoderData }] } : {}),
    };
    const preprocessor = await ort.InferenceSession.create(files.preprocessor, wasm);
    const encoder = await encoderOrt.InferenceSession.create(files.encoder, encoderOptions);
    const decoder = await ort.InferenceSession.create(files.decoder, wasm);
    return new ParakeetModel(ort, encoderOrt, preprocessor, encoder, decoder, parseVocab(files.vocab));
  }

  async transcribe(audio: Float32Array): Promise<string> {
    if (audio.length < MIN_SAMPLES) return "";
    const { Tensor } = this.ort;
    const features = await this.preprocessor.run({
      waveforms: new Tensor("float32", audio, [1, audio.length]),
      waveforms_lens: new Tensor("int64", BigInt64Array.from([BigInt(audio.length)]), [1]),
    });
    // Each ONNX Runtime bundle has its own Tensor class, so the encoder's inputs are rebuilt with its own.
    const rewrap = (t: OrtNamespace.Tensor): OrtNamespace.Tensor =>
      this.encoderOrt === this.ort ? t : new this.encoderOrt.Tensor(t.type, t.data, t.dims);
    const encoded = await this.encoder.run({
      audio_signal: rewrap(features.features as OrtNamespace.Tensor),
      length: rewrap(features.features_lens as OrtNamespace.Tensor),
    });
    const out = encoded.outputs as OrtNamespace.Tensor;
    const frames = Number((encoded.encoded_lengths as OrtNamespace.Tensor).data[0]);
    const total = out.dims[2] as number;
    const data = out.data as Float32Array;
    const blank = this.vocab.length - 1;

    const step: TdtStep<States> = async (t, last, [s1, s2]) => {
      const frame = new Float32Array(ENCODER_DIM);
      for (let c = 0; c < ENCODER_DIM; c++) frame[c] = data[c * total + t] as number;
      const result = await this.decoder.run({
        encoder_outputs: new Tensor("float32", frame, [1, ENCODER_DIM, 1]),
        targets: new Tensor("int32", Int32Array.from([last]), [1, 1]),
        target_length: new Tensor("int32", Int32Array.from([1]), [1]),
        input_states_1: s1,
        input_states_2: s2,
      });
      return {
        logits: (result.outputs as OrtNamespace.Tensor).data as Float32Array,
        states: [result.output_states_1 as OrtNamespace.Tensor, result.output_states_2 as OrtNamespace.Tensor],
      };
    };
    const zeros = (): OrtNamespace.Tensor => new Tensor("float32", new Float32Array(STATE_SIZE), [2, 1, 640]);
    const tokens = await greedyTdt<States>({ frames, blank, step, initialStates: [zeros(), zeros()] });
    return detokenize(tokens, this.vocab);
  }

  async dispose(): Promise<void> {
    await Promise.all([this.preprocessor.release(), this.encoder.release(), this.decoder.release()]);
  }
}
