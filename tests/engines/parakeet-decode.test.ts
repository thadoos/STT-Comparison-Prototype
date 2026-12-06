import { describe, expect, it } from "vitest";
import { greedyTdt, type TdtStep } from "../../src/engines/parakeet/tdt-decode";
import { detokenize, parseVocab } from "../../src/engines/parakeet/vocab";

const BLANK = 5;
const DURATIONS = 5;

/** Logits with a clear winner for the token part and for the duration part. */
function logits(token: number, duration: number): Float32Array {
  const out = new Float32Array(BLANK + 1 + DURATIONS);
  out[token] = 10;
  out[BLANK + 1 + duration] = 10;
  return out;
}

/** A step function that replays scripted (token, duration) answers and records its calls. */
function scripted(answers: [number, number][]) {
  const calls: { frame: number; last: number; states: string }[] = [];
  let i = 0;
  const step: TdtStep<string> = async (frame, last, states) => {
    calls.push({ frame, last, states });
    const [token, duration] = answers[Math.min(i++, answers.length - 1)] as [number, number];
    return { logits: logits(token, duration), states: `${states}+${token}` };
  };
  return { step, calls };
}

describe("greedyTdt", () => {
  it("returns no tokens for zero frames without calling the step", async () => {
    const { step, calls } = scripted([[BLANK, 1]]);
    expect(await greedyTdt({ frames: 0, blank: BLANK, step, initialStates: "s" })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("advances one frame per blank with duration 0 or 1", async () => {
    const { step, calls } = scripted([[BLANK, 0], [BLANK, 1], [BLANK, 0]]);
    expect(await greedyTdt({ frames: 3, blank: BLANK, step, initialStates: "s" })).toEqual([]);
    expect(calls.map((c) => c.frame)).toEqual([0, 1, 2]);
  });

  it("starts from the blank token and zero states, then feeds each emitted token back", async () => {
    const { step, calls } = scripted([[2, 1], [3, 1], [BLANK, 1]]);
    expect(await greedyTdt({ frames: 3, blank: BLANK, step, initialStates: "s" })).toEqual([2, 3]);
    expect(calls.map((c) => c.last)).toEqual([BLANK, 2, 3]);
  });

  it("skips frames by the predicted duration", async () => {
    const { step, calls } = scripted([[2, 3], [BLANK, 4]]);
    expect(await greedyTdt({ frames: 7, blank: BLANK, step, initialStates: "s" })).toEqual([2]);
    expect(calls.map((c) => c.frame)).toEqual([0, 3]);
  });

  it("stays on the same frame after a non-blank token with duration 0", async () => {
    const { step, calls } = scripted([[2, 0], [3, 0], [BLANK, 1]]);
    expect(await greedyTdt({ frames: 1, blank: BLANK, step, initialStates: "s" })).toEqual([2, 3]);
    expect(calls.map((c) => c.frame)).toEqual([0, 0, 0]);
  });

  it("keeps the previous states after a blank and takes the new states after a token", async () => {
    const { step, calls } = scripted([[2, 1], [BLANK, 1], [BLANK, 1]]);
    await greedyTdt({ frames: 3, blank: BLANK, step, initialStates: "s" });
    expect(calls.map((c) => c.states)).toEqual(["s", "s+2", "s+2"]);
  });

  it("moves on after the symbol cap on one frame", async () => {
    const { step, calls } = scripted([[2, 0]]);
    const tokens = await greedyTdt({ frames: 2, blank: BLANK, step, initialStates: "s", maxSymbolsPerStep: 3 });
    expect(tokens).toHaveLength(6);
    expect(calls.map((c) => c.frame)).toEqual([0, 0, 0, 1, 1, 1]);
  });
});

describe("vocab", () => {
  const vocab = parseVocab("<unk> 0\n▁the 1\n▁a 2\nb 3\n<blk> 4\n");

  it("indexes tokens by id and keeps the blank last", () => {
    expect(vocab).toEqual(["<unk>", "▁the", "▁a", "b", "<blk>"]);
  });

  it("joins pieces, turning the word-start marker into a space and trimming", () => {
    expect(detokenize([1, 2, 3], vocab)).toBe("the ab");
  });

  it("drops special and blank tokens", () => {
    const v = ["<|nospeech|>", "▁hi", "<unk>", "<blk>"];
    expect(detokenize([0, 1, 2, 3], v)).toBe("hi");
  });

  it("returns an empty string for no tokens", () => {
    expect(detokenize([], vocab)).toBe("");
  });
});
