import { describe, expect, it } from "vitest";
import type { DetectedBackend } from "../../src/device/device-info";
import { describeBackend, describeDetection, effectiveBackend, resolveBackend } from "../../src/device/resolve-backend";

const gpu: DetectedBackend = { backend: "webgpu", reason: "WebGPU adapter available", hasShaderF16: true, adapterInfo: "apple m2" };
const noGpu: DetectedBackend = { backend: "wasm", reason: "No WebGPU adapter", hasShaderF16: false, adapterInfo: null };

describe("resolveBackend", () => {
  it("auto uses the detected backend and reason", () => {
    expect(resolveBackend(gpu, "auto")).toEqual({ ok: true, backend: "webgpu", reason: "WebGPU adapter available" });
    expect(resolveBackend(noGpu, "auto")).toEqual({ ok: true, backend: "wasm", reason: "No WebGPU adapter" });
  });
  it("wasm is always possible", () => {
    for (const d of [gpu, noGpu]) {
      expect(resolveBackend(d, "wasm")).toEqual({ ok: true, backend: "wasm", reason: "Forced to WASM in settings" });
    }
  });
  it("webgpu works when detected", () => {
    expect(resolveBackend(gpu, "webgpu")).toMatchObject({ ok: true, backend: "webgpu" });
  });
  it("forced webgpu without WebGPU is an error, not a fallback", () => {
    expect(resolveBackend(noGpu, "webgpu")).toEqual({
      ok: false,
      message: "WebGPU is not available in this browser or on this device: No WebGPU adapter",
    });
  });
});

describe("effectiveBackend", () => {
  it("mirrors the resolution and keeps the device capabilities", () => {
    expect(effectiveBackend(gpu, "wasm")).toEqual({ backend: "wasm", reason: "Forced to WASM in settings", hasShaderF16: true, adapterInfo: "apple m2" });
    expect(effectiveBackend(gpu, "auto")).toEqual(gpu);
  });
  it("shows WASM with the failure as the reason when forced WebGPU is unavailable", () => {
    expect(effectiveBackend(noGpu, "webgpu")).toEqual({
      backend: "wasm",
      reason: "WebGPU is not available in this browser or on this device: No WebGPU adapter",
      hasShaderF16: false,
      adapterInfo: null,
    });
  });
});

describe("describeDetection", () => {
  it("names the adapter, thread count and isolation", () => {
    expect(describeDetection(gpu, 4, true)).toBe("WebGPU is available (apple m2). WASM threads: 4. Cross-origin isolation: on.");
    expect(describeDetection({ ...gpu, adapterInfo: null }, 1, false)).toBe(
      "WebGPU is available. WASM threads: 1. Cross-origin isolation: off.",
    );
  });
  it("gives the reason when WebGPU is not available", () => {
    expect(describeDetection(noGpu, 1, false)).toBe("WebGPU is not available: No WebGPU adapter. WASM threads: 1. Cross-origin isolation: off.");
  });
});

describe("describeBackend", () => {
  it("marks forced backends and an unavailable forced WebGPU", () => {
    expect(describeBackend(null, null, "auto")).toBe("Detecting");
    expect(describeBackend(effectiveBackend(gpu, "auto"), gpu, "auto")).toBe("WebGPU");
    expect(describeBackend(effectiveBackend(noGpu, "auto"), noGpu, "auto")).toBe("WASM");
    expect(describeBackend(effectiveBackend(gpu, "wasm"), gpu, "wasm")).toBe("WASM (forced in settings)");
    expect(describeBackend(effectiveBackend(gpu, "webgpu"), gpu, "webgpu")).toBe("WebGPU (forced in settings)");
    expect(describeBackend(effectiveBackend(noGpu, "webgpu"), noGpu, "webgpu")).toBe("WebGPU unavailable (forced in settings)");
  });
});
