// Minimal ambient typings for the AudioWorklet global scope.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor & {
    process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
  },
): void;

const RENDER_QUANTUM = 128;

class RecorderProcessor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    // A missing input (for example a briefly disconnected track) still posts one render quantum
    // of silence, so the recording keeps its timeline.
    const chunk = channel && channel.length > 0 ? new Float32Array(channel) : new Float32Array(RENDER_QUANTUM);
    this.port.postMessage(chunk, [chunk.buffer]);
    return true;
  }
}

registerProcessor("recorder-processor", RecorderProcessor);
