/**
 * Decides which Whisper decode runs next during live transcription. Pure: it holds no audio for
 * partials and starts nothing itself. At most one job is in flight; utterance-end (final) jobs are
 * never dropped and run in order before any partial; a partial is always built from the newest
 * audio, so stale partial requests never exist. Results are applied through sequence numbers, so a
 * late partial can never replace a committed utterance or newer text.
 */

export type DecodeKind = "partial" | "final";

export interface DecodeJob {
  seq: number;
  utterance: number;
  kind: DecodeKind;
  /** Utterance length in samples when the job was taken. */
  samples: number;
  /** The utterance audio for finals; partials read the open utterance when the job is taken. */
  audio: Float32Array | null;
}

export interface DecodeOutcome {
  kind: DecodeKind;
  utterance: number;
  text: string;
}

interface Active {
  id: number;
  samples: number;
  /** Utterance length when the last partial decode started. */
  decodedAt: number;
}

export class DecodeScheduler {
  private seq = 0;
  private nextUtterance = 1;
  private active: Active | null = null;
  private finals: DecodeJob[] = [];
  private inFlight: DecodeJob | null = null;
  /** Utterances at or below this id were dropped by reset(). */
  private resetBelow = 0;
  /** Committed or cancelled utterances: nothing more applies to them. */
  private readonly closed = new Set<number>();
  /** Sequence number of the newest applied partial, per open utterance. */
  private readonly appliedPartial = new Map<number, number>();

  /** @param minNewSamples new audio needed in the open utterance before the next partial decode. */
  constructor(private readonly minNewSamples: number) {}

  get busy(): boolean {
    return this.inFlight !== null;
  }

  /** True while a decode runs or a final waits. */
  get pending(): boolean {
    return this.inFlight !== null || this.finals.length > 0;
  }

  get activeUtterance(): number | null {
    return this.active?.id ?? null;
  }

  /** Opens an utterance. An utterance still open is abandoned without a final. */
  begin(): number {
    if (this.active) this.cancel();
    const id = this.nextUtterance++;
    this.active = { id, samples: 0, decodedAt: 0 };
    return id;
  }

  /** Records the open utterance's length. */
  update(samples: number): void {
    if (this.active) this.active.samples = samples;
  }

  /** Closes the open utterance and queues its final decode. Returns its id, or null if none was open. */
  end(audio: Float32Array): number | null {
    const a = this.active;
    if (!a) return null;
    this.active = null;
    this.finals.push({ seq: 0, utterance: a.id, kind: "final", samples: audio.length, audio });
    return a.id;
  }

  /** Abandons the open utterance; its partials stop applying. */
  cancel(): number | null {
    const a = this.active;
    if (!a) return null;
    this.active = null;
    this.commit(a.id);
    return a.id;
  }

  /** The job to start now, marked in flight; null while one is in flight or nothing is due. */
  take(): DecodeJob | null {
    if (this.inFlight) return null;
    const final = this.finals.shift();
    if (final) {
      final.seq = ++this.seq;
      this.inFlight = final;
      return final;
    }
    const a = this.active;
    if (!a || a.samples === 0 || a.samples - a.decodedAt < this.minNewSamples) return null;
    a.decodedAt = a.samples;
    const job: DecodeJob = { seq: ++this.seq, utterance: a.id, kind: "partial", samples: a.samples, audio: null };
    this.inFlight = job;
    return job;
  }

  /** Reports the text of job `seq`; returns what to show, or null if the result is stale. */
  complete(seq: number, text: string): DecodeOutcome | null {
    const job = this.inFlight;
    if (!job || job.seq !== seq) return null;
    this.inFlight = null;
    if (this.isClosed(job.utterance)) return null;
    if (job.kind === "final") {
      this.commit(job.utterance);
      return { kind: "final", utterance: job.utterance, text };
    }
    const applied = this.appliedPartial.get(job.utterance) ?? 0;
    if (seq <= applied) return null;
    this.appliedPartial.set(job.utterance, seq);
    return { kind: "partial", utterance: job.utterance, text };
  }

  /** Reports that job `seq` failed. A failed final still commits its utterance (as nothing). */
  fail(seq: number): DecodeOutcome | null {
    const job = this.inFlight;
    if (!job || job.seq !== seq) return null;
    this.inFlight = null;
    if (job.kind !== "final" || this.isClosed(job.utterance)) return null;
    this.commit(job.utterance);
    return { kind: "final", utterance: job.utterance, text: "" };
  }

  /** Drops every queued job and the open utterance; a result still in flight is ignored. */
  reset(): void {
    this.active = null;
    this.finals = [];
    this.inFlight = null;
    this.resetBelow = this.nextUtterance - 1;
    this.closed.clear();
    this.appliedPartial.clear();
  }

  private isClosed(id: number): boolean {
    return id <= this.resetBelow || this.closed.has(id);
  }

  private commit(id: number): void {
    this.closed.add(id);
    this.appliedPartial.delete(id);
  }
}
