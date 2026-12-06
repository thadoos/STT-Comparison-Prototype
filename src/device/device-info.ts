import type { DeviceInfo } from "../log/schema";

interface GpuAdapterLike {
  features?: { has(name: string): boolean };
  info?: { vendor?: string; architecture?: string; description?: string };
}
interface GpuLike {
  requestAdapter(): Promise<GpuAdapterLike | null>;
}

function getGpu(): GpuLike | undefined {
  return (navigator as unknown as { gpu?: GpuLike }).gpu;
}

function describeAdapter(adapter: GpuAdapterLike): string | null {
  const info = adapter.info;
  if (!info) return null;
  const parts = [info.vendor, info.architecture || info.description].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(" ") : null;
}

/** What the browser and device offer: `backend` is the best available, not necessarily the one in use. */
export interface DetectedBackend {
  backend: "webgpu" | "wasm";
  reason: string;
  hasShaderF16: boolean;
  adapterInfo: string | null;
}

export async function detectBackend(): Promise<DetectedBackend> {
  const gpu = typeof navigator === "undefined" ? undefined : getGpu();
  if (!gpu) return { backend: "wasm", reason: "WebGPU not available", hasShaderF16: false, adapterInfo: null };
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return { backend: "wasm", reason: "No WebGPU adapter", hasShaderF16: false, adapterInfo: null };
    return {
      backend: "webgpu",
      reason: "WebGPU adapter available",
      hasShaderF16: adapter.features?.has("shader-f16") ?? false,
      adapterInfo: describeAdapter(adapter),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { backend: "wasm", reason: `WebGPU adapter request failed: ${msg}`, hasShaderF16: false, adapterInfo: null };
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    if (!navigator.storage?.estimate) return null;
    const e = await navigator.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}

export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export function wasmThreads(): number {
  return globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency ?? 1) : 1;
}

export async function getDeviceInfo(): Promise<DeviceInfo> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: { platform?: string };
  };
  const backend = await detectBackend();
  let persisted = false;
  try {
    persisted = (await navigator.storage?.persisted?.()) ?? false;
  } catch {
    persisted = false;
  }
  return {
    userAgent: nav.userAgent,
    platform: nav.userAgentData?.platform || nav.platform,
    memoryGb: nav.deviceMemory ?? null,
    cores: nav.hardwareConcurrency ?? null,
    webgpu: backend.backend === "webgpu",
    gpuAdapter: backend.adapterInfo,
    storagePersisted: persisted,
  };
}
