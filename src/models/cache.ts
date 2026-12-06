import type { ModelId } from "../types";
import { getEntry, requiredFiles } from "./catalogue";

/**
 * Transformers.js 4.3.2 stores browser downloads in the Cache API under
 * env.cacheKey (default "transformers-cache"), keyed by the remote URL
 * `https://huggingface.co/{repo}/resolve/{revision}/{file}`.
 * ModelRegistry exists but needs a loaded config and reports no sizes,
 * so the Cache API is used directly.
 */
export const CACHE_NAME = "transformers-cache";

function marker(id: ModelId): string {
  const { repo, revision } = getEntry(id);
  if (!repo || !revision) throw new Error(`Model has no repo: ${id}`);
  return `/${repo}/resolve/${revision}/`;
}

async function openCache(): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  return caches.open(CACHE_NAME);
}

export async function cachedState(id: ModelId, dtype: Record<string, string>): Promise<{ cached: boolean; bytes: number }> {
  const cache = await openCache();
  if (!cache) return { cached: false, bytes: 0 };
  const m = marker(id);
  const keys = await cache.keys();
  const urls = keys.map((r) => r.url);
  let bytes = 0;
  for (const file of requiredFiles(id, dtype)) {
    const key = keys.find((_, i) => urls[i]?.includes(m) && urls[i]?.endsWith(`/${file}`));
    if (!key) return { cached: false, bytes: 0 };
    const res = await cache.match(key);
    if (!res) return { cached: false, bytes: 0 };
    const len = Number(res.headers.get("content-length"));
    bytes += Number.isFinite(len) ? len : 0;
  }
  return { cached: true, bytes };
}

/**
 * Deletes the given files of `id` (paths as in `requiredFiles`, with the `.part-N` entries of files stored
 * in parts), leaving its other files, so one
 * backend's variant can be removed while files the other variant needs stay.
 */
export async function deleteFiles(id: ModelId, files: readonly string[]): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  const m = marker(id);
  for (const req of await cache.keys()) {
    if (req.url.includes(m) && files.some((f) => req.url.endsWith(`/${f}`) || req.url.includes(`/${f}.part-`))) await cache.delete(req);
  }
}

export async function deleteAllModels(): Promise<void> {
  if (typeof caches === "undefined") return;
  await caches.delete(CACHE_NAME);
}
