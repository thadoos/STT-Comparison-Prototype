import { describe, expect, it } from "vitest";
import { browserFamilies, familyIdOf, selectedCounts, variantStatus } from "../../src/ui/model-browser/groups";

describe("browserFamilies", () => {
  it("lists the local families in catalogue order with their models", () => {
    const f = browserFamilies(false);
    expect(f.map((x) => x.id)).toEqual(["whisper", "distil-whisper", "moonshine", "parakeet"]);
    expect(f.map((x) => x.label)).toEqual(["Whisper", "Distil-Whisper", "Moonshine", "Parakeet"]);
    expect(f[0]?.models.map((m) => m.id)).toEqual([
      "whisper-tiny.en",
      "whisper-base.en",
      "whisper-small.en",
      "whisper-medium.en",
      "whisper-large-v3-turbo",
    ]);
    expect(f[2]?.models.map((m) => m.shortLabel)).toEqual(["moonshine-tiny", "moonshine-base"]);
  });

  it("adds Web Speech as a last family when asked", () => {
    const f = browserFamilies(true);
    expect(f.at(-1)).toMatchObject({ id: "web-speech", label: "Web Speech" });
    expect(f.at(-1)?.models.map((m) => m.id)).toEqual(["web-speech"]);
  });
});

describe("familyIdOf and selectedCounts", () => {
  it("maps a variant key to its family", () => {
    expect(familyIdOf("whisper-tiny.en@wasm")).toBe("whisper");
    expect(familyIdOf("distil-small.en@webgpu")).toBe("distil-whisper");
    expect(familyIdOf("moonshine-base@wasm")).toBe("moonshine");
    expect(familyIdOf("web-speech")).toBe("web-speech");
  });

  it("counts selected variants per family", () => {
    expect(
      selectedCounts(["whisper-tiny.en@wasm", "whisper-tiny.en@webgpu", "moonshine-base@wasm", "web-speech"]),
    ).toEqual({ whisper: 2, moonshine: 1, "web-speech": 1 });
    expect(selectedCounts([])).toEqual({});
  });
});

describe("variantStatus", () => {
  const base = { downloading: null, queued: false, cached: false, bytes: 0 };
  const MB = 1024 * 1024;

  it("reports a downloaded variant with its size", () => {
    expect(variantStatus({ state: { ...base, cached: true, bytes: 120 * MB }, ready: true, mb: 120, unavailable: null })).toEqual({
      text: "Downloaded, 120 MB",
      tone: "ready",
    });
  });
  it("reports progress, queueing and checking", () => {
    expect(variantStatus({ state: { ...base, downloading: 0.426 }, ready: true, mb: 120, unavailable: null })).toEqual({
      text: "Downloading 43%",
      tone: "busy",
    });
    expect(variantStatus({ state: { ...base, queued: true }, ready: true, mb: 120, unavailable: null })).toEqual({
      text: "Queued",
      tone: "busy",
    });
    expect(variantStatus({ state: base, ready: false, mb: 120, unavailable: null })).toEqual({ text: "Checking", tone: "busy" });
  });
  it("says not downloaded with the approximate size, or why the backend is unavailable", () => {
    expect(variantStatus({ state: base, ready: true, mb: 41, unavailable: null })).toEqual({
      text: "Not downloaded, about\u00a041\u00a0MB",
      tone: "missing",
    });
    expect(variantStatus({ state: base, ready: true, mb: null, unavailable: null }).text).toBe("Not downloaded");
    expect(variantStatus({ state: base, ready: true, mb: 120, unavailable: "No WebGPU adapter" })).toEqual({
      text: "No WebGPU adapter",
      tone: "unavailable",
    });
  });
  it("still shows a downloaded variant as downloaded when its backend is unavailable", () => {
    expect(variantStatus({ state: { ...base, cached: true, bytes: 2 * MB }, ready: true, mb: 41, unavailable: "No WebGPU adapter" }).tone).toBe(
      "unavailable",
    );
  });
});
