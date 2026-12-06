import { describe, expect, it } from "vitest";
import { clipHash, liveHash, parseRoute, resultsHash } from "../../src/ui/route";

describe("parseRoute", () => {
  it("treats empty and root hashes as the queue", () => {
    expect(parseRoute("")).toEqual({ page: "queue" });
    expect(parseRoute("#")).toEqual({ page: "queue" });
    expect(parseRoute("#/")).toEqual({ page: "queue" });
  });

  it("parses the results page", () => {
    expect(parseRoute("#/results")).toEqual({ page: "results" });
    expect(parseRoute("#/results/")).toEqual({ page: "results" });
  });

  it("parses the live page", () => {
    expect(parseRoute("#/live")).toEqual({ page: "live" });
    expect(parseRoute("#/live/")).toEqual({ page: "live" });
    expect(parseRoute("#/live/x")).toEqual({ page: "queue" });
    expect(parseRoute(liveHash())).toEqual({ page: "live" });
  });

  it("parses a clip id", () => {
    expect(parseRoute("#/clip/abc")).toEqual({ page: "clip", clipId: "abc" });
  });

  it("accepts the old results/<id> form as a clip page", () => {
    expect(parseRoute("#/results/abc")).toEqual({ page: "clip", clipId: "abc" });
  });

  it("decodes encoded ids", () => {
    expect(parseRoute("#/clip/a%20b%2Fc")).toEqual({ page: "clip", clipId: "a b/c" });
  });

  it("falls back for a malformed or missing id", () => {
    expect(parseRoute("#/clip/%E0%A4%A")).toEqual({ page: "queue" });
    expect(parseRoute("#/clip")).toEqual({ page: "queue" });
    expect(parseRoute("#/clip/")).toEqual({ page: "queue" });
    expect(parseRoute("#/results/%E0%A4%A")).toEqual({ page: "results" });
  });

  it("treats junk as the queue", () => {
    expect(parseRoute("#results")).toEqual({ page: "queue" });
    expect(parseRoute("#/resultsx")).toEqual({ page: "queue" });
    expect(parseRoute("#/other/abc")).toEqual({ page: "queue" });
    expect(parseRoute("#/results/a/b")).toEqual({ page: "queue" });
    expect(parseRoute("junk")).toEqual({ page: "queue" });
  });
});

describe("hash builders", () => {
  it("round-trips", () => {
    expect(resultsHash()).toBe("#/results");
    expect(parseRoute(resultsHash())).toEqual({ page: "results" });
    const id = "a b/c";
    expect(parseRoute(clipHash(id))).toEqual({ page: "clip", clipId: id });
  });
});
