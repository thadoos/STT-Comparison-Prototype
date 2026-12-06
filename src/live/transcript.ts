/** The in-memory live transcript: committed lines in order, plus in-progress partial lines. */

export interface TranscriptLine {
  id: number;
  text: string;
  final: boolean;
}

export class LiveTranscript {
  private readonly map = new Map<number, TranscriptLine>();

  /** Lines in id order. */
  get lines(): TranscriptLine[] {
    return [...this.map.values()].sort((a, b) => a.id - b.id);
  }

  /** Shows partial text for `id`; ignored once the line is committed. */
  partial(id: number, text: string): boolean {
    const line = this.map.get(id);
    if (line?.final) return false;
    if (line && line.text === text) return false;
    this.map.set(id, { id, text, final: false });
    return true;
  }

  /** Commits `id`; empty text removes the line. */
  commit(id: number, text: string): void {
    if (text.trim().length === 0) this.map.delete(id);
    else this.map.set(id, { id, text, final: true });
  }

  remove(id: number): void {
    this.map.delete(id);
  }

  /** Removes the partial lines. */
  dropPartials(): void {
    for (const [id, line] of this.map) if (!line.final) this.map.delete(id);
  }

  clear(): void {
    this.map.clear();
  }

  /** Committed lines, one per line. */
  text(): string {
    return this.lines
      .filter((l) => l.final)
      .map((l) => l.text)
      .join("\n");
  }
}
