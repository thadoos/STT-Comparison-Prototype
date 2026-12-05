import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isWebSpeechSupported, WebSpeechEngine, type SpeechRecognitionLike } from "../../src/engines/web-speech/web-speech-engine";

class FakeRec implements SpeechRecognitionLike {
  lang = "";
  continuous = false;
  interimResults = false;
  processLocally?: boolean;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: SpeechRecognitionLike["onend"] = null;
  starts = 0;
  start() {
    this.starts++;
  }
  stop() {
    queueMicrotask(() => this.onend?.());
  }
  abort() {}
  result(resultIndex: number, items: { t: string; final: boolean; c?: number }[]) {
    const results = items.map((i) => Object.assign([{ transcript: i.t, confidence: i.c ?? 0 }], { isFinal: i.final }));
    this.onresult?.({ resultIndex, results } as unknown as SpeechRecognitionEvent);
  }
  fail(error: string) {
    this.onerror?.({ error, message: "" } as unknown as SpeechRecognitionErrorEvent);
  }
}

describe("WebSpeechEngine", () => {
  let rec: FakeRec;
  beforeEach(() => {
    rec = new FakeRec();
  });
  afterEach(() => vi.useRealTimers());

  it("is unsupported in node", () => {
    expect(isWebSpeechSupported()).toBe(false);
  });

  it("accumulates text, counts revisions, restarts after silence", async () => {
    const eng = new WebSpeechEngine("en-GB", () => rec);
    const interims: string[] = [];
    eng.on("interim", (e) => interims.push(e.text ?? ""));
    await eng.start();
    expect([rec.lang, rec.continuous, rec.interimResults]).toEqual(["en-GB", true, true]);
    rec.result(0, [{ t: "turn of", final: false }]);
    rec.result(0, [{ t: "turn on", final: true, c: 0.8 }]);
    rec.onend?.();
    expect(rec.starts).toBe(2);
    rec.result(0, [{ t: "the light", final: false }]);
    expect(interims.at(-1)).toBe("turn on the light");
    rec.result(0, [{ t: "the light", final: true, c: 0.6 }]);
    const r = await eng.stop();
    expect(r.finalText).toBe("turn on the light");
    expect(r.interimCount).toBe(2);
    expect(r.revisions).toBe(1);
    expect(r.confidence).toBeCloseTo(0.7);
    expect(r.firstTextMs).not.toBeNull();
    expect(r.processingMs).toBe(0);
    expect(r.processing).toBe("unknown");
    expect(r.error).toBeNull();
    expect(await eng.stop()).toBe(r);
  });

  it("maps errors and does not reject stop", async () => {
    const eng = new WebSpeechEngine("en-GB", () => rec);
    const errors: string[] = [];
    eng.on("error", (e) => errors.push(e.text ?? ""));
    await eng.start();
    rec.fail("not-allowed");
    rec.onend?.();
    const r = await eng.stop();
    expect(r.error?.kind).toBe("unsupported");
    expect(r.processingMs).toBeNull();
    expect(rec.starts).toBe(1);
    expect(errors).toEqual(["not-allowed"]);
  });

  it("reports processLocally and resolves after 5 s if end never fires", async () => {
    vi.useFakeTimers();
    rec.processLocally = true;
    rec.stop = () => {};
    const eng = new WebSpeechEngine("en-GB", () => rec);
    await eng.start();
    const p = eng.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await p).processing).toBe("on-device");
  });
});
