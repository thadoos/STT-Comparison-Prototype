import { describe, expect, it } from "vitest";
import { createStore, type AppState } from "../../src/state/store";
import { DEFAULT_TAGS } from "../../src/types";
import { buildClip, scriptInput } from "../../src/ui/recording";

const store = createStore({ clips: [], sessionId: "s" } as unknown as AppState);
const base = {
  pcm16k: new Float32Array(160),
  stats: { durationMs: 10 } as never,
  capture: {} as never,
  models: [],
};

describe("scriptInput", () => {
  it("makes the sentence the reference text and tags the clip as a sentence", () => {
    const clip = buildClip(store, { ...base, ...scriptInput("The kettle has just boiled.") });
    expect(clip.referenceText).toBe("The kettle has just boiled.");
    expect(clip.tags).toEqual({ ...DEFAULT_TAGS, type: "sentence" });
  });

  it("leaves a free recording with no reference and the default tags", () => {
    const clip = buildClip(store, { ...base, ...scriptInput(null) });
    expect(clip.referenceText).toBe("");
    expect(clip.tags).toEqual(DEFAULT_TAGS);
  });
});
