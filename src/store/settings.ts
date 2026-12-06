import { isVariantKey } from "../models/variant";
import { DEFAULT_SETTINGS, MODEL_IDS, type ConstraintChoice, type ModelId, type Settings } from "../types";

const KEY = "stt-compare.settings";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function choice(v: unknown, fallback: ConstraintChoice): ConstraintChoice {
  return v === "default" || v === "on" || v === "off" ? v : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function readStored(): unknown {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Stored settings, field by field, with defaults for anything missing or invalid. Fields that no
 * longer exist (the former global `backend` setting) are ignored. `selectedModels` keeps only
 * variant keys; bare model ids from older settings are read by `legacySelectedModels`.
 */
export function loadSettings(): Settings {
  const parsed = readStored();
  const d = DEFAULT_SETTINGS;
  if (!isRecord(parsed)) return { ...d, capture: { ...d.capture }, selectedModels: [...d.selectedModels] };
  const cap = isRecord(parsed.capture) ? parsed.capture : {};
  return {
    capture: {
      echoCancellation: choice(cap.echoCancellation, d.capture.echoCancellation),
      noiseSuppression: choice(cap.noiseSuppression, d.capture.noiseSuppression),
      autoGainControl: choice(cap.autoGainControl, d.capture.autoGainControl),
    },
    selectedModels: Array.isArray(parsed.selectedModels) ? parsed.selectedModels.filter(isVariantKey) : [...d.selectedModels],
    unloadAfterBatch: typeof parsed.unloadAfterBatch === "boolean" ? parsed.unloadAfterBatch : d.unloadAfterBatch,
    timeoutMinMs: num(parsed.timeoutMinMs, d.timeoutMinMs),
    timeoutMultiplier: num(parsed.timeoutMultiplier, d.timeoutMultiplier),
    webSpeechLang: typeof parsed.webSpeechLang === "string" ? parsed.webSpeechLang : d.webSpeechLang,
  };
}

/**
 * Bare Whisper model ids in the stored selection, from settings saved before models were chosen
 * per backend. They are migrated to variants once the device's backends and downloads are known.
 */
export function legacySelectedModels(): ModelId[] {
  const parsed = readStored();
  if (!isRecord(parsed) || !Array.isArray(parsed.selectedModels)) return [];
  return parsed.selectedModels.filter((m): m is ModelId => m !== "web-speech" && MODEL_IDS.includes(m as ModelId));
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
