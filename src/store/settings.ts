import { DEFAULT_SETTINGS, type ModelId, type Settings } from "../types";

const KEY = "stt-compare.settings";
const MODEL_IDS: readonly ModelId[] = [
  "whisper-tiny.en", "whisper-base.en", "whisper-small.en", "whisper-medium.en", "whisper-large-v3-turbo", "web-speech",
];

export function loadSettings(): Settings {
  let parsed: Partial<Settings> = {};
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) parsed = JSON.parse(raw) as Partial<Settings>;
  } catch {
    parsed = {};
  }
  const merged: Settings = {
    ...DEFAULT_SETTINGS,
    ...parsed,
    capture: { ...DEFAULT_SETTINGS.capture, ...(parsed.capture ?? {}) },
  };
  merged.selectedModels = Array.isArray(parsed.selectedModels)
    ? parsed.selectedModels.filter((m): m is ModelId => MODEL_IDS.includes(m))
    : DEFAULT_SETTINGS.selectedModels;
  return merged;
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
