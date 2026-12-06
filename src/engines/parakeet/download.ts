export type CacheLike = Pick<Cache, "match" | "put">;

export interface DownloadOptions {
  /** Consecutive failed attempts without new progress before giving up. */
  maxRetries?: number;
  /** Pause before the nth retry is `retryDelayMs * n`. */
  retryDelayMs?: number;
  /** Files larger than this are stored as parts of this size. */
  partBytes?: number;
}

/**
 * One cache entry per 64 MB. A single entry of more than about 2 GB cannot be stored or read
 * back in Chrome, and the fp32 encoder weights are 2.4 GB.
 */
const DEFAULT_PART_BYTES = 64 * 1024 * 1024;

/** Marks a failure that retrying cannot fix (an HTTP error status or a cache write error). */
class FatalError extends Error {}

const partUrl = (url: string, index: number): string => `${url}.part-${index}`;

/** Timeouts, rate limiting and server errors pass; any other HTTP error status is final. */
const RETRYABLE_STATUS = (status: number): boolean => status === 408 || status === 429 || status >= 500;

/** How many leading parts of `url` are in the cache at exactly `partBytes` each. */
async function countFullParts(cache: CacheLike, url: string, partBytes: number): Promise<number> {
  let n = 0;
  for (;;) {
    const part = await cache.match(partUrl(url, n));
    if (!part || Number(part.headers.get("content-length")) !== partBytes) return n;
    n++;
  }
}

/** Copies the first `count` cached parts into `out`; false when one is missing or the wrong size. */
async function fillFromParts(cache: CacheLike, url: string, out: Uint8Array, count: number, partBytes: number): Promise<boolean> {
  if (count * partBytes > out.byteLength) return false;
  for (let i = 0; i < count; i++) {
    const part = await cache.match(partUrl(url, i));
    if (!part) return false;
    const bytes = await readBytes(part);
    if (bytes.byteLength !== partBytes) return false;
    out.set(bytes, i * partBytes);
  }
  return true;
}

/** Parses the total size from `Content-Range: bytes a-b/total`. */
function rangeTotal(res: Response): number {
  const m = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
  return m ? Number(m[1]) : 0;
}

async function put(cache: CacheLike, url: string, body: BodyInit | null, headers: Record<string, string>): Promise<void> {
  try {
    await cache.put(url, new Response(body, { headers }));
  } catch (err) {
    throw new FatalError(`Could not store ${url} (${err instanceof Error ? err.message : String(err)})`);
  }
}

/**
 * The cached bytes of `url`, or undefined when it is not fully cached. A large file is a manifest
 * entry (total size in content-length, part count in `x-parts`) plus one entry per part.
 */
async function readCached(cache: CacheLike, url: string): Promise<Uint8Array | undefined> {
  const hit = await cache.match(url);
  if (!hit) return undefined;
  const parts = Number(hit.headers.get("x-parts")) || 0;
  if (parts === 0) return readBytes(hit);
  const size = Number(hit.headers.get("content-length")) || 0;
  const out = new Uint8Array(size);
  let offset = 0;
  for (let i = 0; i < parts; i++) {
    const part = await cache.match(partUrl(url, i));
    if (!part) return undefined;
    const bytes = await readBytes(part);
    if (offset + bytes.byteLength > size) return undefined;
    out.set(bytes, offset);
    offset += bytes.byteLength;
  }
  return offset === size ? out : undefined;
}

/**
 * Returns the bytes of `url`, downloading them into the cache first when missing. A dropped or
 * short transfer resumes with a Range request from the bytes already received (or restarts when
 * the server ignores Range). Large files are stored as parts, and the manifest entry that makes a
 * file count as downloaded is written last, only once every byte has arrived and matches the size.
 */
export async function fetchFile(
  cache: CacheLike,
  url: string,
  onProgress: (loaded: number, total: number) => void,
  fetchFn: typeof fetch = fetch,
  { maxRetries = 5, retryDelayMs = 1000, partBytes = DEFAULT_PART_BYTES }: DownloadOptions = {},
): Promise<Uint8Array> {
  const cached = await readCached(cache, url);
  if (cached) {
    onProgress(cached.byteLength, cached.byteLength);
    return cached;
  }
  let out = null as Uint8Array<ArrayBuffer> | null;
  let chunks: Uint8Array[] = [];
  // Full parts left in the cache by an earlier attempt (stopped, timed out or failed) are reused.
  let prefill = await countFullParts(cache, url, partBytes);
  let loaded = prefill * partBytes;
  let written = loaded;
  let total = 0;
  let best = 0;
  let failures = 0;
  for (;;) {
    try {
      const res = await fetchFn(url, loaded > 0 ? { headers: { Range: `bytes=${loaded}-` } } : undefined);
      if (!res.ok || !res.body) {
        const message = `Download failed (${res.status}): ${url}`;
        throw RETRYABLE_STATUS(res.status) ? new Error(message) : new FatalError(message);
      }
      if (loaded > 0 && res.status !== 206) {
        loaded = 0;
        written = 0;
        prefill = 0;
        chunks = [];
      }
      total = rangeTotal(res) || loaded + (Number(res.headers.get("content-length")) || 0);
      if (total > 0 && out?.byteLength !== total) out = new Uint8Array(total);
      if (prefill > 0) {
        if (!out || !(await fillFromParts(cache, url, out, prefill, partBytes))) {
          // The parts cannot be used: drop this response and download from the start.
          await res.body.cancel();
          loaded = 0;
          written = 0;
          prefill = 0;
          continue;
        }
        prefill = 0;
        onProgress(loaded, total);
      }
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (out) {
          if (loaded + value.byteLength > total) throw new FatalError(`Response is longer than its content-length: ${url}`);
          out.set(value, loaded);
        } else {
          chunks.push(value);
        }
        loaded += value.byteLength;
        while (out && total > partBytes && loaded - written >= partBytes) {
          await put(cache, partUrl(url, written / partBytes), out.subarray(written, written + partBytes), { "content-length": String(partBytes) });
          written += partBytes;
        }
        onProgress(loaded, total);
      }
      if (total > 0 && loaded !== total) throw new Error(`Incomplete download (${loaded} of ${total} bytes): ${url}`);
      break;
    } catch (err) {
      if (err instanceof FatalError) throw err;
      // The limit is on consecutive failures that made no progress, not on the whole file: a
      // multi-gigabyte transfer drops several times and each resume gets a fresh budget.
      if (loaded > best) {
        best = loaded;
        failures = 0;
      }
      if (failures >= maxRetries) throw err;
      failures++;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * failures));
    }
  }
  if (!out) {
    out = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  if (loaded <= partBytes) {
    await put(cache, url, out, { "content-length": String(loaded) });
  } else {
    if (written < loaded) await put(cache, partUrl(url, written / partBytes), out.subarray(written), { "content-length": String(loaded - written) });
    await put(cache, url, null, { "content-length": String(loaded), "x-parts": String(Math.ceil(loaded / partBytes)) });
  }
  return out;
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
