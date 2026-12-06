import { beforeEach, describe, expect, it } from "vitest";
import { legacySelectedModels, loadSettings, saveSettings } from "../../src/store/settings";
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
  it("keeps only variant keys in the selection", () => {
    data.set(KEY, JSON.stringify({ selectedModels: ["whisper-base.en@wasm", "whisper-base.en@cpu", "bogus", 3, "web-speech"] }));
    expect(loadSettings().selectedModels).toEqual(["whisper-base.en@wasm", "web-speech"]);
  });
  it("selects nothing by default", () => {
    expect(DEFAULT_SETTINGS.selectedModels).toEqual([]);
  });
  it("falls back per field on wrong types", () => {
    data.set(KEY, JSON.stringify({ capture: { echoCancellation: "maybe", noiseSuppression: "on" }, timeoutMinMs: "x", unloadAfterBatch: true }));
    const s = loadSettings();
    expect(s.capture.echoCancellation).toBe("default");
    expect(s.capture.noiseSuppression).toBe("on");
    expect(s.timeoutMinMs).toBe(DEFAULT_SETTINGS.timeoutMinMs);
    expect(s.unloadAfterBatch).toBe(true);
  });
  it("ignores the stale global backend setting without error", () => {
    data.set(KEY, JSON.stringify({ backend: "webgpu", unloadAfterBatch: true }));
    const s = loadSettings();
    expect(s.unloadAfterBatch).toBe(true);
    expect("backend" in s).toBe(false);
    saveSettings(s);
    expect(JSON.parse(data.get(KEY) ?? "{}")).not.toHaveProperty("backend");
  });
  it("round-trips valid settings", () => {
    const s: Settings = {
      capture: { echoCancellation: "off", noiseSuppression: "on", autoGainControl: "default" },
      selectedModels: ["whisper-small.en@webgpu", "whisper-small.en@wasm", "web-speech"],
      unloadAfterBatch: true,
      timeoutMinMs: 1000,
      timeoutMultiplier: 5,
      webSpeechLang: "en-US",
    };
    saveSettings(s);
    expect(loadSettings()).toEqual(s);
  });
});

describe("legacySelectedModels", () => {
  it("returns bare Whisper ids from settings stored before variants", () => {
    data.set(KEY, JSON.stringify({ selectedModels: ["whisper-tiny.en", "web-speech", "whisper-base.en@wasm", "bogus"] }));
    expect(legacySelectedModels()).toEqual(["whisper-tiny.en"]);
    expect(loadSettings().selectedModels).toEqual(["web-speech", "whisper-base.en@wasm"]);
  });
  it("is empty without stored settings", () => {
    expect(legacySelectedModels()).toEqual([]);
  });
});
