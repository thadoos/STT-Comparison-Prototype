import { describe, expect, it } from "vitest";
import { NORMALISER_VERSION, normalise, normaliseWithPunctuation } from "../../src/metrics/normalise";

describe("normalise", () => {
  it("has a version", () => expect(NORMALISER_VERSION).toBe("2"));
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

describe("normaliseWithPunctuation", () => {
  const n = normaliseWithPunctuation;
  it("keeps sentence marks as standalone tokens", () => {
    expect(n("What time is it?")).toBe("what time is it ?");
    expect(n("Yes, please; thanks: ok!")).toBe("yes , please ; thanks : ok !");
    expect(n("Hello. World")).toBe("hello . world");
  });
  it("is the same as normalise without marks", () => expect(n("Turn ON the light")).toBe(normalise("Turn ON the light")));
  it("collapses runs of the same mark only", () => {
    expect(n("Wait...")).toBe("wait .");
    expect(n("What?!")).toBe("what ? !");
    expect(n("Really???")).toBe("really ?");
    expect(n("Wait…")).toBe("wait .");
    expect(n("a, , b")).toBe("a , , b");
  });
  it("treats quotes, brackets, hyphens and dashes as spaces", () => {
    expect(n('He said "stop" (twice) - well-known')).toBe("he said stop twice well known");
    expect(n('"Stop!"')).toBe("stop !");
  });
  it("spells numbers, with decimal points as words", () => {
    expect(n("It costs 3.5 today.")).toBe("it costs three point five today .");
    expect(n("1,200 dogs, 3 cats")).toBe("one thousand two hundred dogs , three cats");
    expect(n("Light 3.")).toBe("light three .");
  });
  it("handles apostrophes like normalise", () => {
    expect(n("Don't go, it\u2019s late.")).toBe("don't go , it's late .");
    expect(n("'quoted', text")).toBe("quoted , text");
  });
  it("splits marks inside abbreviations", () => expect(n("e.g. this")).toBe("e . g . this"));
  it("returns empty for empty input", () => expect(n("  ")).toBe(""));
});
