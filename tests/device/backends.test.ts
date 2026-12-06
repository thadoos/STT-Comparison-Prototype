import { describe, expect, it } from "vitest";
import { backendUnavailableReason, describeAvailableBackends, isBackendAvailable, legacyBackend } from "../../src/device/backends";
import type { DetectedBackend } from "../../src/device/device-info";

const gpu: DetectedBackend = { backend: "webgpu", reason: "WebGPU adapter available", hasShaderF16: true, adapterInfo: "apple m1" };
const noGpu: DetectedBackend = { backend: "wasm", reason: "No WebGPU adapter", hasShaderF16: false, adapterInfo: null };

describe("backends", () => {
  it("always offers WASM and WebGPU only where detected", () => {
    expect(isBackendAvailable(noGpu, "wasm")).toBe(true);
    expect(isBackendAvailable(null, "wasm")).toBe(true);
    expect(isBackendAvailable(gpu, "webgpu")).toBe(true);
    expect(isBackendAvailable(noGpu, "webgpu")).toBe(false);
    expect(isBackendAvailable(null, "webgpu")).toBe(false);
  });

  it("gives the reason WebGPU is unavailable", () => {
    expect(backendUnavailableReason(gpu, "webgpu")).toBeNull();
    expect(backendUnavailableReason(noGpu, "wasm")).toBeNull();
    expect(backendUnavailableReason(noGpu, "webgpu")).toBe("WebGPU is not available: No WebGPU adapter");
  });

  it("describes the available backends", () => {
    expect(describeAvailableBackends(null)).toBe("Detecting");
    expect(describeAvailableBackends(gpu)).toBe("WebGPU (apple m1) and WASM");
    expect(describeAvailableBackends(noGpu)).toBe("WASM only. WebGPU is not available: No WebGPU adapter");
  });

  it("the legacy backend is the detected one", () => {
    expect(legacyBackend(gpu)).toBe("webgpu");
    expect(legacyBackend(noGpu)).toBe("wasm");
    expect(legacyBackend(null)).toBe("wasm");
  });
});
