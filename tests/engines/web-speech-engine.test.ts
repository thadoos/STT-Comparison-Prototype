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
    vi.useFakeTimers();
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
    await vi.advanceTimersByTimeAsync(250);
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

  it("reports final segments and interim text separately", async () => {
    const eng = new WebSpeechEngine("en-GB", () => rec);
    const seen: [string[], string][] = [];
    eng.onTranscript((finals, interim) => seen.push([finals, interim]));
    await eng.start();
    rec.result(0, [{ t: "turn on", final: false }]);
    rec.result(0, [{ t: "turn on", final: true }, { t: "the", final: false }]);
    rec.onend?.();
    await vi.advanceTimersByTimeAsync(250);
    rec.result(0, [{ t: "the light", final: true }]);
    expect(seen).toEqual([
      [[], "turn on"],
      [["turn on"], "the"],
      [["turn on", "the light"], ""],
    ]);
    await eng.stop();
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
    rec.processLocally = true;
    rec.stop = () => {};
    const abort = vi.spyOn(rec, "abort");
    const eng = new WebSpeechEngine("en-GB", () => rec);
    await eng.start();
    const p = eng.stop();
    await vi.advanceTimersByTimeAsync(5000);
    const r = await p;
    expect(r.processing).toBe("on-device");
    expect(abort).toHaveBeenCalled();
    expect(r.finalText).toBe("");
  });

  async function started() {
    const eng = new WebSpeechEngine("en-GB", () => rec);
    await eng.start();
    return eng;
  }

  it("restarts after a delay on no-speech and keeps error null", async () => {
    const eng = await started();
    rec.fail("no-speech");
    rec.onend?.();
    expect(rec.starts).toBe(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(rec.starts).toBe(2);
    const r = await eng.stop();
    expect(r.error).toBeNull();
  });

  it("does not restart after stop(), including during the delay", async () => {
    const eng = await started();
    rec.onend?.();
    const r = await eng.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec.starts).toBe(1);
    expect(r.error).toBeNull();
    const eng2 = await started();
    const p = eng2.stop();
    await vi.advanceTimersByTimeAsync(0);
    await p;
    rec.onend?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec.starts).toBe(2);
  });

  it("does not restart after a fatal error", async () => {
    const eng = await started();
    rec.fail("network");
    rec.onend?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec.starts).toBe(1);
    expect((await eng.stop()).error?.kind).toBe("other");
  });

  it("caps restarts without results", async () => {
    const eng = await started();
    for (let i = 0; i < 5; i++) {
      rec.onend?.();
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(rec.starts).toBe(6);
    rec.onend?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec.starts).toBe(6);
    const r = await eng.stop();
    expect(r.error).toEqual({ kind: "other", message: "Recognition kept ending without results" });
  });

  it("resets the restart count when a result arrives", async () => {
    const eng = await started();
    for (let i = 0; i < 8; i++) {
      rec.result(0, [{ t: "a", final: false }]);
      rec.onend?.();
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(rec.starts).toBe(9);
    expect((await eng.stop()).error).toBeNull();
  });

  it("dispose aborts, nulls handlers and clears timers", async () => {
    const eng = await started();
    const abort = vi.spyOn(rec, "abort");
    rec.onend?.();
    eng.dispose();
    expect(abort).toHaveBeenCalled();
    expect([rec.onresult, rec.onerror, rec.onend]).toEqual([null, null, null]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("measures processingMs for a final after stop() and emits final", async () => {
    const eng = await started();
    const finals: string[] = [];
    eng.on("final", (e) => finals.push(e.text ?? ""));
    rec.result(0, [{ t: "hello", final: false }]);
    rec.stop = () => {};
    const p = eng.stop();
    await vi.advanceTimersByTimeAsync(120);
    rec.result(0, [{ t: "hello world", final: true, c: 0.9 }]);
    rec.onend?.();
    const r = await p;
    expect(r.processingMs).toBeGreaterThanOrEqual(100);
    expect(r.finalText).toBe("hello world");
    expect(finals).toEqual(["hello world"]);
  });

  it("maps start() failures", async () => {
    rec.start = () => {
      throw Object.assign(new Error("busy"), { name: "InvalidStateError" });
    };
    await expect(new WebSpeechEngine("en-GB", () => rec).start()).rejects.toMatchObject({ kind: "other" });
    rec.start = () => {
      throw Object.assign(new Error("no"), { name: "NotAllowedError" });
    };
    await expect(new WebSpeechEngine("en-GB", () => rec).start()).rejects.toMatchObject({ kind: "unsupported" });
  });
  it("a repeated end event during the restart delay schedules one restart", async () => {
    const eng = new WebSpeechEngine("en-GB", () => rec);
    await eng.start();
    rec.onend?.();
    rec.onend?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rec.starts).toBe(2);
  });

  it("a fatal error during the restart delay prevents the restart and stop() resolves at once", async () => {
    const eng = new WebSpeechEngine("en-GB", () => rec);
    await eng.start();
    rec.onend?.();
    rec.fail("network");
    await vi.advanceTimersByTimeAsync(250);
    expect(rec.starts).toBe(1);
    let resolved = false;
    const p = eng.stop().then((r) => {
      resolved = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(true);
    expect((await p).error?.message).toBe("network");
  });

  it("dispose resolves a pending stop() with the gathered result", async () => {
    rec.stop = () => {}; // end never fires
    const eng = new WebSpeechEngine("en-GB", () => rec);
    await eng.start();
    rec.result(0, [{ t: "hello there", final: true, c: 0.9 }]);
    const p = eng.stop();
    eng.dispose();
    const r = await p;
    expect(r.finalText).toBe("hello there");
    expect(r.confidence).toBeCloseTo(0.9);
  });
});
