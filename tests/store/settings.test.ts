import { beforeEach, describe, expect, it } from "vitest";
import { loadSettings, saveSettings } from "../../src/store/settings";
import { DEFAULT_SETTINGS, type Settings } from "../../src/types";

const KEY = "stt-compare.settings";
const data = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => void data.set(k, v),
  removeItem: (k: string) => void data.delete(k),
  clear: () => data.clear(),
  key: () => null,
  length: 0,
} as Storage;

beforeEach(() => data.clear());

describe("loadSettings", () => {
  it("returns defaults when nothing stored", () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it("returns defaults for corrupt JSON", () => {
    data.set(KEY, "{not json");
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it("returns defaults for stored null", () => {
    data.set(KEY, "null");
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it("returns defaults for stored array", () => {
    data.set(KEY, "[1,2]");
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
  it("drops invalid model ids", () => {
    data.set(KEY, JSON.stringify({ selectedModels: ["whisper-base.en", "bogus", 3] }));
    expect(loadSettings().selectedModels).toEqual(["whisper-base.en"]);
  });
  it("falls back per field on wrong types", () => {
    data.set(KEY, JSON.stringify({ capture: { echoCancellation: "maybe", noiseSuppression: "on" }, timeoutMinMs: "x", unloadAfterBatch: true }));
    const s = loadSettings();
    expect(s.capture.echoCancellation).toBe("default");
    expect(s.capture.noiseSuppression).toBe("on");
    expect(s.timeoutMinMs).toBe(DEFAULT_SETTINGS.timeoutMinMs);
    expect(s.unloadAfterBatch).toBe(true);
  });
  it("defaults the backend to auto when absent (settings saved before the field existed)", () => {
    data.set(KEY, JSON.stringify({ unloadAfterBatch: true }));
    expect(loadSettings().backend).toBe("auto");
  });
  it("accepts each backend preference and falls back to auto for unknown values", () => {
    for (const backend of ["auto", "webgpu", "wasm"] as const) {
      data.set(KEY, JSON.stringify({ backend }));
      expect(loadSettings().backend).toBe(backend);
    }
    for (const backend of ["cpu", "WASM", 3, null, {}]) {
      data.set(KEY, JSON.stringify({ backend }));
      expect(loadSettings().backend).toBe("auto");
    }
  });
  it("round-trips valid settings", () => {
    const s: Settings = {
      capture: { echoCancellation: "off", noiseSuppression: "on", autoGainControl: "default" },
      selectedModels: ["whisper-small.en", "web-speech"],
      unloadAfterBatch: true,
      timeoutMinMs: 1000,
      timeoutMultiplier: 5,
      webSpeechLang: "en-US",
      backend: "webgpu",
    };
    saveSettings(s);
    expect(loadSettings()).toEqual(s);
  });
});
