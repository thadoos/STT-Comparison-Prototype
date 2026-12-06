import type { WhisperBackend } from "../types";
import type { DetectedBackend } from "./device-info";

/**
 * Which Whisper backends this device offers. WASM always works; WebGPU only where detection
 * found an adapter. There is no global backend choice: each run target names its backend.
 */
export function isBackendAvailable(detected: DetectedBackend | null, backend: WhisperBackend): boolean {
  return backend === "wasm" || detected?.backend === "webgpu";
}

/** Why `backend` cannot run here, or null when it can. Before detection WebGPU counts as unavailable. */
export function backendUnavailableReason(detected: DetectedBackend | null, backend: WhisperBackend): string | null {
  if (isBackendAvailable(detected, backend)) return null;
  return detected ? `WebGPU is not available: ${detected.reason}` : "Checking WebGPU support";
}

/** The "Available backends" line of the info panel. */
export function describeAvailableBackends(detected: DetectedBackend | null): string {
  if (!detected) return "Detecting";
  if (detected.backend === "webgpu") return `WebGPU${detected.adapterInfo ? ` (${detected.adapterInfo})` : ""} and WASM`;
  return `WASM only. WebGPU is not available: ${detected.reason}`;
}

/**
 * The backend this device ran local models on before backends were chosen per model (the detected
 * one). Used to migrate stored selections and clips that name a model without a backend.
 */
export function legacyBackend(detected: DetectedBackend | null): WhisperBackend {
  return detected?.backend ?? "wasm";
}
