/**
 * Counts interim results and revisions. A revision is an interim whose text is not an
 * extension of the previous interim (compared after trimming).
 */
export class InterimTracker {
  private previous: string | null = null;
  private pushed = 0;
  private revised = 0;

  push(text: string): void {
    const current = text.trim();
    if (this.previous !== null && !current.startsWith(this.previous)) this.revised++;
    this.previous = current;
    this.pushed++;
  }

  get count(): number {
    return this.pushed;
  }

  get revisions(): number {
    return this.revised;
  }
}
