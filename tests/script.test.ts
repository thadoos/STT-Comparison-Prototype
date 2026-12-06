import { describe, expect, it } from "vitest";
import { createDeck } from "../src/script/deck";
import { SCRIPT_SENTENCES } from "../src/script/sentences";

/** A repeatable random source for the shuffle. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) % 4294967296;
    return a / 4294967296;
  };
}

describe("SCRIPT_SENTENCES", () => {
  it("has 100 to 200 distinct, short, non-empty sentences", () => {
    expect(SCRIPT_SENTENCES.length).toBeGreaterThanOrEqual(100);
    expect(SCRIPT_SENTENCES.length).toBeLessThanOrEqual(200);
    expect(new Set(SCRIPT_SENTENCES).size).toBe(SCRIPT_SENTENCES.length);
    for (const s of SCRIPT_SENTENCES) {
      expect(s.trim()).toBe(s);
      const words = s.split(/\s+/).length;
      expect(words).toBeGreaterThanOrEqual(3);
      expect(words).toBeLessThanOrEqual(16);
    }
  });
});

describe("createDeck", () => {
  const items = ["a", "b", "c", "d", "e"];

  it("goes through every sentence once before repeating", () => {
    const deck = createDeck(items, seeded(1));
    const first = Array.from({ length: items.length }, () => deck.next());
    expect([...first].sort()).toEqual(items);
  });

  it("never gives the same sentence twice in a row, across reshuffles", () => {
    const deck = createDeck(items, seeded(7));
    let last = deck.next();
    for (let i = 0; i < 200; i++) {
      const next = deck.next();
      expect(next).not.toBe(last);
      last = next;
    }
  });

  it("copes with a single sentence", () => {
    const deck = createDeck(["only"], seeded(3));
    expect(deck.next()).toBe("only");
    expect(deck.next()).toBe("only");
  });

  it("needs at least one sentence", () => {
    expect(() => createDeck([])).toThrow();
  });
});
