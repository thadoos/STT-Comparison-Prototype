import type { BackendPreference } from "../types";
import type { DetectedBackend } from "./device-info";

export type WhisperBackend = DetectedBackend["backend"];

export type BackendResolution =
  | { ok: true; backend: WhisperBackend; reason: string }
  | { ok: false; message: string };

/**
 * Applies the tester's backend preference to what was detected. WASM always works. WebGPU is
 * only possible when detection found it; a forced WebGPU never falls back silently.
 */
export function resolveBackend(detected: DetectedBackend, preference: BackendPreference): BackendResolution {
  if (preference === "wasm") return { ok: true, backend: "wasm", reason: "Forced to WASM in settings" };
  if (preference === "webgpu") {
    if (detected.backend === "webgpu") return { ok: true, backend: "webgpu", reason: "Forced to WebGPU in settings" };
    return { ok: false, message: `WebGPU is not available in this browser or on this device: ${detected.reason}` };
  }
  return { ok: true, backend: detected.backend, reason: detected.reason };
}

/**
 * The backend the app shows and sizes models for. A forced WebGPU that is unavailable shows
 * WASM here (so sizes and cache checks still make sense) with the failure as the reason;
 * loading a model fails in that case rather than running on WASM.
 */
export function effectiveBackend(detected: DetectedBackend, preference: BackendPreference): DetectedBackend {
  const r = resolveBackend(detected, preference);
  return {
    backend: r.ok ? r.backend : "wasm",
    reason: r.ok ? r.reason : r.message,
    hasShaderF16: detected.hasShaderF16,
    adapterInfo: detected.adapterInfo,
  };
}

const NAMES: Record<WhisperBackend, string> = { webgpu: "WebGPU", wasm: "WASM" };

/** What detection found, for the settings hint. */
export function describeDetection(detected: DetectedBackend, wasmThreads: number, isolated: boolean): string {
  const gpu =
    detected.backend === "webgpu"
      ? `WebGPU is available${detected.adapterInfo ? ` (${detected.adapterInfo})` : ""}.`
      : `WebGPU is not available: ${detected.reason}.`;
  return `${gpu} WASM threads: ${wasmThreads}. Cross-origin isolation: ${isolated ? "on" : "off"}.`;
}

/** The backend line of the info panel. */
export function describeBackend(
  effective: DetectedBackend | null,
  detected: DetectedBackend | null,
  preference: BackendPreference,
): string {
  if (!effective || !detected) return "Detecting";
  if (!resolveBackend(detected, preference).ok) return "WebGPU unavailable (forced in settings)";
  return `${NAMES[effective.backend]}${preference === "auto" ? "" : " (forced in settings)"}`;
}
