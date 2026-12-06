import { describe, expect, it, vi } from "vitest";
import { cachedResponse } from "../../src/engines/parakeet/download";

const URL_A = "https://huggingface.co/o/r/resolve/rev/a.bin";

/** A minimal in-memory Cache whose `put` reads the whole body, as the real one does. */
function fakeCache() {
  const store = new Map<string, { body: ArrayBuffer; headers: Headers }>();
  return {
    store,
    async match(url: string) {
      const hit = store.get(url);
      return hit ? new Response(hit.body.slice(0), { headers: hit.headers }) : undefined;
    },
    async put(url: string, res: Response) {
      store.set(url, { body: await res.arrayBuffer(), headers: new Headers(res.headers) });
    },
  };
}

function chunked(parts: number[][], headers: Record<string, string>): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(new Uint8Array(p));
      c.close();
    },
  });
  return new Response(stream, { headers });
}

describe("cachedResponse", () => {
  it("downloads once, stores the bytes under the URL and reports progress up to the total", async () => {
    const cache = fakeCache();
    const fetchFn = vi.fn(async () => chunked([[1, 2], [3, 4, 5]], { "content-length": "5" }));
    const progress: [number, number][] = [];

    const res = await cachedResponse(cache, URL_A, (l, t) => progress.push([l, t]), fetchFn as unknown as typeof fetch);

    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
    expect(cache.store.has(URL_A)).toBe(true);
    expect(progress.at(-1)).toEqual([5, 5]);
  });

  it("serves a cached file without fetching and reports it complete", async () => {
    const cache = fakeCache();
    await cache.put(URL_A, new Response(new Uint8Array([9, 9, 9]), { headers: { "content-length": "3" } }));
    const fetchFn = vi.fn();
    const progress: [number, number][] = [];

    await cachedResponse(cache, URL_A, (l, t) => progress.push([l, t]), fetchFn as unknown as typeof fetch);

    expect(fetchFn).not.toHaveBeenCalled();
    expect(progress).toEqual([[3, 3]]);
  });

  it("stores nothing when the body is shorter than content-length", async () => {
    const cache = fakeCache();
    const fetchFn = async () => chunked([[1, 2]], { "content-length": "5" });

    await expect(cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch)).rejects.toThrow(/incomplete/i);
    expect(cache.store.size).toBe(0);
  });

  it("rejects a failed HTTP response without storing anything", async () => {
    const cache = fakeCache();
    const fetchFn = async () => new Response("nope", { status: 404 });

    await expect(cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch)).rejects.toThrow(/404/);
    expect(cache.store.size).toBe(0);
  });
});
