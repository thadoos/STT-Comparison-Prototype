/** One decoder_joint call: the logits are `blank + 1` token scores followed by the duration scores. */
export type TdtStep<S> = (frame: number, lastToken: number, states: S) => Promise<{ logits: Float32Array; states: S }>;

export interface TdtOptions<S> {
  /** Number of encoder frames. */
  frames: number;
  /** Id of the blank token; token logits are indices 0..blank, duration logits follow. */
  blank: number;
  step: TdtStep<S>;
  initialStates: S;
  /** Most tokens emitted on one frame before moving on. */
  maxSymbolsPerStep?: number;
}

function argmax(values: Float32Array, from: number, to: number): number {
  let best = from;
  for (let i = from + 1; i < to; i++) if ((values[i] as number) > (values[best] as number)) best = i;
  return best;
}

/**
 * Greedy token-and-duration transducer decoding. Each call picks the best token and the best
 * duration; a duration above zero jumps that many frames, otherwise the frame advances only after
 * a blank or once the symbol cap is hit. Recurrent states change only when a token is emitted.
 */
export async function greedyTdt<S>(opts: TdtOptions<S>): Promise<number[]> {
  const { frames, blank, step } = opts;
  const cap = opts.maxSymbolsPerStep ?? 10;
  const tokens: number[] = [];
  let states = opts.initialStates;
  let last = blank;
  let t = 0;
  let emitted = 0;
  while (t < frames) {
    const result = await step(t, last, states);
    const token = argmax(result.logits, 0, blank + 1);
    const duration = argmax(result.logits, blank + 1, result.logits.length) - blank - 1;
    if (token !== blank) {
      states = result.states;
      tokens.push(token);
      last = token;
      emitted++;
    }
    if (duration > 0) {
      t += duration;
      emitted = 0;
    } else if (token === blank || emitted === cap) {
      t += 1;
      emitted = 0;
    }
  }
  return tokens;
}
