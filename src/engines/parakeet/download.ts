export type CacheLike = Pick<Cache, "match" | "put">;

/**
 * Returns the cached response for `url`, downloading it into the cache first when missing.
 * The body is streamed into the cache and counted; a short or failed download rejects before
 * anything is stored, so a partial file never looks downloaded.
 */
export async function cachedResponse(
  cache: CacheLike,
  url: string,
  onProgress: (loaded: number, total: number) => void,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const hit = await cache.match(url);
  if (hit) {
    const size = Number(hit.headers.get("content-length")) || 0;
    onProgress(size, size);
    return hit;
  }
  const res = await fetchFn(url);
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let loaded = 0;
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        onProgress(loaded, total);
        controller.enqueue(chunk);
      },
      flush() {
        if (total > 0 && loaded !== total) throw new Error(`Incomplete download (${loaded} of ${total} bytes): ${url}`);
      },
    }),
  );
  await cache.put(url, new Response(counted, { headers: { "content-length": String(total || loaded) } }));
  const stored = await cache.match(url);
  if (!stored) throw new Error(`Download was not cached: ${url}`);
  return stored;
}
