import { BACKEND_PREFERENCES, DEFAULT_SETTINGS, MODEL_IDS, type BackendPreference, type ConstraintChoice, type ModelId, type Settings } from "../types";

const KEY = "stt-compare.settings";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function choice(v: unknown, fallback: ConstraintChoice): ConstraintChoice {
  return v === "default" || v === "on" || v === "off" ? v : fallback;
}

function backendPreference(v: unknown, fallback: BackendPreference): BackendPreference {
  return BACKEND_PREFERENCES.includes(v as BackendPreference) ? (v as BackendPreference) : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function loadSettings(): Settings {
  let parsed: unknown = null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const d = DEFAULT_SETTINGS;
  if (!isRecord(parsed)) return { ...d, capture: { ...d.capture }, selectedModels: [...d.selectedModels] };
  const cap = isRecord(parsed.capture) ? parsed.capture : {};
  return {
    capture: {
      echoCancellation: choice(cap.echoCancellation, d.capture.echoCancellation),
      noiseSuppression: choice(cap.noiseSuppression, d.capture.noiseSuppression),
      autoGainControl: choice(cap.autoGainControl, d.capture.autoGainControl),
    },
    selectedModels: Array.isArray(parsed.selectedModels)
      ? parsed.selectedModels.filter((m): m is ModelId => MODEL_IDS.includes(m as ModelId))
      : [...d.selectedModels],
    unloadAfterBatch: typeof parsed.unloadAfterBatch === "boolean" ? parsed.unloadAfterBatch : d.unloadAfterBatch,
    timeoutMinMs: num(parsed.timeoutMinMs, d.timeoutMinMs),
    timeoutMultiplier: num(parsed.timeoutMultiplier, d.timeoutMultiplier),
    webSpeechLang: typeof parsed.webSpeechLang === "string" ? parsed.webSpeechLang : d.webSpeechLang,
    backend: backendPreference(parsed.backend, d.backend),
  };
}

export function saveSettings(s: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
