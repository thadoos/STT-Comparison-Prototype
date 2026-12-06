import { describe, expect, it } from "vitest";
import { DecodeScheduler } from "../../src/live/scheduler";

const MIN = 700;

describe("DecodeScheduler", () => {
  it("waits for enough new audio before a partial", () => {
    const s = new DecodeScheduler(MIN);
    const u = s.begin();
    s.update(500);
    expect(s.take()).toBeNull();
    s.update(800);
    const job = s.take();
    expect(job).toMatchObject({ utterance: u, kind: "partial", samples: 800, audio: null });
    expect(s.busy).toBe(true);
    // Only one in flight.
    s.update(5000);
    expect(s.take()).toBeNull();
    expect(s.complete(job!.seq, "hello")).toEqual({ kind: "partial", utterance: u, text: "hello" });
    // The next partial covers the newest audio.
    expect(s.take()).toMatchObject({ kind: "partial", samples: 5000 });
  });

  it("measures new audio from the start of the last decode", () => {
    const s = new DecodeScheduler(MIN);
    s.begin();
    s.update(800);
    const a = s.take()!;
    s.update(1200);
    s.complete(a.seq, "a");
    expect(s.take()).toBeNull();
    s.update(1500);
    expect(s.take()).toMatchObject({ samples: 1500 });
  });

  it("runs finals before partials and in utterance order", () => {
    const s = new DecodeScheduler(MIN);
    const u1 = s.begin();
    s.update(1000);
    const p1 = s.take()!;
    s.end(new Float32Array(1600));
    const u2 = s.begin();
    s.update(900);
    const u2end = new Float32Array(1000);
    s.end(u2end);
    const u3 = s.begin();
    s.update(2000);
    // The partial of the ended utterance may still show until its final arrives.
    expect(s.complete(p1.seq, "partial one")).toEqual({ kind: "partial", utterance: u1, text: "partial one" });
    const f1 = s.take()!;
    expect(f1).toMatchObject({ kind: "final", utterance: u1, samples: 1600 });
    expect(s.complete(f1.seq, "one")).toEqual({ kind: "final", utterance: u1, text: "one" });
    const f2 = s.take()!;
    expect(f2).toMatchObject({ kind: "final", utterance: u2 });
    expect(f2.audio).toBe(u2end);
    s.complete(f2.seq, "two");
    expect(s.take()).toMatchObject({ kind: "partial", utterance: u3, samples: 2000 });
  });

  it("never lets a partial overwrite a committed utterance", () => {
    const s = new DecodeScheduler(MIN);
    const u = s.begin();
    s.update(1000);
    const p = s.take()!;
    s.end(new Float32Array(1000));
    // A result for the wrong sequence number is ignored and leaves the job in flight.
    expect(s.complete(p.seq + 1, "bogus")).toBeNull();
    expect(s.busy).toBe(true);
    s.complete(p.seq, "early");
    const f = s.take()!;
    s.complete(f.seq, "final");
    // A duplicate late result of either job is dropped.
    expect(s.complete(p.seq, "late")).toBeNull();
    expect(s.complete(f.seq, "again")).toBeNull();
    expect(s.activeUtterance).toBeNull();
    expect(u).toBe(1);
  });

  it("drops partials of a cancelled utterance but keeps earlier finals", () => {
    const s = new DecodeScheduler(MIN);
    const u1 = s.begin();
    s.update(1000);
    s.end(new Float32Array(1000));
    s.begin();
    s.update(1000);
    s.cancel();
    const f = s.take()!;
    expect(f.utterance).toBe(u1);
    expect(s.complete(f.seq, "kept")).toEqual({ kind: "final", utterance: u1, text: "kept" });
    expect(s.take()).toBeNull();
  });

  it("a failed final commits the utterance as nothing", () => {
    const s = new DecodeScheduler(MIN);
    const u = s.begin();
    s.end(new Float32Array(10));
    const f = s.take()!;
    expect(s.fail(f.seq)).toEqual({ kind: "final", utterance: u, text: "" });
    expect(s.busy).toBe(false);
  });

  it("reset ignores the job in flight and drops queued finals", () => {
    const s = new DecodeScheduler(MIN);
    s.begin();
    s.update(1000);
    const p = s.take()!;
    s.end(new Float32Array(1000));
    s.reset();
    expect(s.pending).toBe(false);
    expect(s.take()).toBeNull();
    expect(s.complete(p.seq, "late")).toBeNull();
    // New utterances after a reset work normally.
    const u = s.begin();
    s.update(800);
    const j = s.take()!;
    expect(s.complete(j.seq, "fresh")).toEqual({ kind: "partial", utterance: u, text: "fresh" });
  });
});
