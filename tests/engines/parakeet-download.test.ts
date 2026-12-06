import { describe, expect, it, vi } from "vitest";
import { cachedResponse, readBytes } from "../../src/engines/parakeet/download";

const URL_A = "https://huggingface.co/o/r/resolve/rev/a.bin";
const NO_WAIT = { retryDelayMs: 0 };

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

function chunked(parts: number[][], headers: Record<string, string>, status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(new Uint8Array(p));
      c.close();
    },
  });
  return new Response(stream, { headers, status });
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

    await expect(cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch, NO_WAIT)).rejects.toThrow(/incomplete/i);
    expect(cache.store.size).toBe(0);
  });

  it("rejects a failed HTTP response without storing anything", async () => {
    const cache = fakeCache();
    const fetchFn = async () => new Response("nope", { status: 404 });

    await expect(cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch)).rejects.toThrow(/404/);
    expect(cache.store.size).toBe(0);
  });

  describe("when the connection drops mid-download", () => {
    /** A body that delivers `parts` and then errors, like a dropped connection. */
    function dropping(parts: number[][], headers: Record<string, string>, status = 200): Response {
      // error() discards queued chunks, so the failure is raised only after the parts were read.
      let sent = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true;
            for (const p of parts) c.enqueue(new Uint8Array(p));
          } else {
            c.error(new TypeError("network error"));
          }
        },
      });
      return new Response(stream, { headers, status });
    }

    it("resumes with a Range request from the bytes already received and stores the whole file", async () => {
      const cache = fakeCache();
      const calls: (string | undefined)[] = [];
      const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get("range") ?? undefined;
        calls.push(range);
        if (!range) return dropping([[1, 2, 3]], { "content-length": "5" });
        return chunked([[4, 5]], { "content-length": "2", "content-range": "bytes 3-4/5" }, 206);
      });
      const progress: [number, number][] = [];

      const res = await cachedResponse(cache, URL_A, (l, t) => progress.push([l, t]), fetchFn as unknown as typeof fetch, NO_WAIT);

      expect(calls).toEqual([undefined, "bytes=3-"]);
      expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
      expect(progress.at(-1)).toEqual([5, 5]);
    });

    it("starts over when the server ignores the Range request", async () => {
      const cache = fakeCache();
      let call = 0;
      const fetchFn = async () =>
        ++call === 1 ? dropping([[1, 2, 3]], { "content-length": "5" }) : chunked([[1, 2, 3, 4, 5]], { "content-length": "5" });

      const res = await cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch, NO_WAIT);

      expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 4, 5]);
    });

    it("gives up after the retry limit and stores nothing", async () => {
      const cache = fakeCache();
      const fetchFn = vi.fn(async () => dropping([[1]], { "content-length": "5" }));

      await expect(
        cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch, { retryDelayMs: 0, maxRetries: 2 }),
      ).rejects.toThrow(/network error/);
      expect(fetchFn).toHaveBeenCalledTimes(3);
      expect(cache.store.size).toBe(0);
    });

    it("does not retry an HTTP error", async () => {
      const cache = fakeCache();
      const fetchFn = vi.fn(async () => new Response("nope", { status: 404 }));

      await expect(cachedResponse(cache, URL_A, () => {}, fetchFn as unknown as typeof fetch, NO_WAIT)).rejects.toThrow(/404/);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    });
  });
});

describe("readBytes", () => {
  it("reads a body of known length into one array", async () => {
    const res = chunked([[1, 2], [3], [4, 5]], { "content-length": "5" });
    expect([...(await readBytes(res))]).toEqual([1, 2, 3, 4, 5]);
  });

  it("reads a body of unknown length", async () => {
    const res = chunked([[1, 2], [3]], {});
    expect([...(await readBytes(res))]).toEqual([1, 2, 3]);
  });

  it("returns only the bytes received when the body is shorter than content-length", async () => {
    const res = chunked([[1, 2]], { "content-length": "5" });
    expect([...(await readBytes(res))]).toEqual([1, 2]);
  });

  it("fails when the body is longer than content-length", async () => {
    const res = chunked([[1, 2, 3]], { "content-length": "2" });
    await expect(readBytes(res)).rejects.toThrow(/longer than/i);
  });
});
