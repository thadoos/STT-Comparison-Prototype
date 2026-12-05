import { describe, expect, it } from "vitest";
import { NORMALISER_VERSION, normalise } from "../../src/metrics/normalise";

describe("normalise", () => {
  it("has a version", () => expect(NORMALISER_VERSION).toBe("1"));
  it("lowercases and strips punctuation", () =>
    expect(normalise("Turn ON the light, please!")).toBe("turn on the light please"));
  it("spells digits", () => {
    expect(normalise("light 3")).toBe("light three");
    expect(normalise("21 dogs")).toBe("twenty one dogs");
    expect(normalise("1,200")).toBe("one thousand two hundred");
    expect(normalise("0")).toBe("zero");
    expect(normalise("999,999,999")).toBe(
      "nine hundred ninety nine million nine hundred ninety nine thousand nine hundred ninety nine",
    );
    expect(normalise("100")).toBe("one hundred");
  });
  it("reads decimals digit by digit", () => expect(normalise("3.14")).toBe("three point one four"));
  it("keeps intra-word apostrophes only", () => {
    expect(normalise("don't")).toBe("don't");
    expect(normalise("'quoted' text")).toBe("quoted text");
  });
  it("collapses whitespace and trims", () => expect(normalise("  a \n\t b  ")).toBe("a b"));
});
