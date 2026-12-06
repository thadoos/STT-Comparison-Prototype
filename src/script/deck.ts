/** A shuffled pass through a list of sentences: each comes up once before any repeats, and never twice in a row. */
export interface Deck {
  next(): string;
}

export function createDeck(items: readonly string[], random: () => number = Math.random): Deck {
  if (items.length === 0) throw new Error("A deck needs at least one sentence.");
  let order: string[] = [];
  let last: string | null = null;

  function shuffled(): string[] {
    const a = [...items];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j] as string, a[i] as string];
    }
    // Do not open a new pass with the sentence that ended the last one.
    if (a.length > 1 && a[a.length - 1] === last) [a[0], a[a.length - 1]] = [a[a.length - 1] as string, a[0] as string];
    return a;
  }

  return {
    next(): string {
      if (order.length === 0) order = shuffled();
      const sentence = order.pop() as string;
      last = sentence;
      return sentence;
    },
  };
}
