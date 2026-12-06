export type CacheLike = Pick<Cache, "match" | "put">;

export interface DownloadOptions {
  /** Reconnections after a dropped or short transfer before giving up. */
  maxRetries?: number;
  /** Pause before the nth retry is `retryDelayMs * n`. */
  retryDelayMs?: number;
}

/** Bytes kept as loose chunks before they are folded into a Blob, which the browser can keep on disk. */
const FOLD_BYTES = 32 * 1024 * 1024;

class HttpError extends Error {}

/** Parses the total size from `Content-Range: bytes a-b/total`. */
function rangeTotal(res: Response): number {
  const m = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
  return m ? Number(m[1]) : 0;
}

/**
 * Returns the cached response for `url`, downloading it into the cache first when missing.
 * A dropped or short transfer resumes with a Range request from the bytes already received (or
 * restarts when the server ignores Range). The file is stored only once it is complete and its
 * size matches, so a partial file never looks downloaded.
 */
export async function cachedResponse(
  cache: CacheLike,
  url: string,
  onProgress: (loaded: number, total: number) => void,
  fetchFn: typeof fetch = fetch,
  { maxRetries = 5, retryDelayMs = 1000 }: DownloadOptions = {},
): Promise<Response> {
  const hit = await cache.match(url);
  if (hit) {
    const size = Number(hit.headers.get("content-length")) || 0;
    onProgress(size, size);
    return hit;
  }
  let blob = new Blob();
  let parts: Uint8Array<ArrayBuffer>[] = [];
  let pending = 0;
  let loaded = 0;
  let total = 0;
  const reset = (): void => {
    blob = new Blob();
    parts = [];
    pending = 0;
    loaded = 0;
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchFn(url, loaded > 0 ? { headers: { Range: `bytes=${loaded}-` } } : undefined);
      if (!res.ok || !res.body) throw new HttpError(`Download failed (${res.status}): ${url}`);
      if (loaded > 0 && res.status !== 206) reset();
      total = rangeTotal(res) || loaded + (Number(res.headers.get("content-length")) || 0);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value as Uint8Array<ArrayBuffer>);
        pending += value.byteLength;
        loaded += value.byteLength;
        if (pending >= FOLD_BYTES) {
          blob = new Blob([blob, ...parts]);
          parts = [];
          pending = 0;
        }
        onProgress(loaded, total);
      }
      if (total > 0 && loaded !== total) throw new Error(`Incomplete download (${loaded} of ${total} bytes): ${url}`);
      break;
    } catch (err) {
      if (err instanceof HttpError || attempt >= maxRetries) throw err;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
    }
  }
  const body = new Blob([blob, ...parts]);
  await cache.put(url, new Response(body, { headers: { "content-length": String(body.size) } }));
  const stored = await cache.match(url);
  if (!stored) throw new Error(`Download was not cached: ${url}`);
  return stored;
}

/**
 * Reads a response body into one array, chunk by chunk. `arrayBuffer()` on a response of more
 * than about 2 GB fails in Chrome, which the 2.4 GB fp32 weights would hit.
 */
export async function readBytes(res: Response): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const size = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  if (size > 0) {
    const out = new Uint8Array(size);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) throw new Error("Response is longer than its content-length");
      out.set(value, offset);
      offset += value.byteLength;
    }
    return offset === size ? out : out.subarray(0, offset);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
