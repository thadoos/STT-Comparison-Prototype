import { describe, expect, it, vi } from "vitest";
import { fetchFile, readBytes } from "../../src/engines/parakeet/download";

const URL_A = "https://huggingface.co/o/r/resolve/rev/a.bin";
const NO_WAIT = { retryDelayMs: 0 };
const bytes = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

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

/** A body that delivers `parts` and then errors, like a dropped connection. */
function dropping(parts: number[][], headers: Record<string, string>): Response {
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
  return new Response(stream, { headers });
}

const asFetch = (fn: unknown): typeof fetch => fn as typeof fetch;

describe("fetchFile", () => {
  it("downloads a small file once, stores it as a single entry and reports progress to the total", async () => {
    const cache = fakeCache();
    const fetchFn = vi.fn(async () => chunked([[1, 2], [3, 4, 5]], { "content-length": "5" }));
    const progress: [number, number][] = [];

    const data = await fetchFile(cache, URL_A, (l, t) => progress.push([l, t]), asFetch(fetchFn));

    expect([...data]).toEqual([1, 2, 3, 4, 5]);
    expect([...cache.store.keys()]).toEqual([URL_A]);
    expect(cache.store.get(URL_A)?.headers.get("content-length")).toBe("5");
    expect(progress.at(-1)).toEqual([5, 5]);
  });

  it("serves a cached file without fetching and reports it complete", async () => {
    const cache = fakeCache();
    await cache.put(URL_A, new Response(new Uint8Array([9, 9, 9]), { headers: { "content-length": "3" } }));
    const fetchFn = vi.fn();
    const progress: [number, number][] = [];

    const data = await fetchFile(cache, URL_A, (l, t) => progress.push([l, t]), asFetch(fetchFn));

    expect([...data]).toEqual([9, 9, 9]);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(progress).toEqual([[3, 3]]);
  });

  it("stores nothing when the body stays shorter than content-length", async () => {
    const cache = fakeCache();
    const fetchFn = async () => chunked([[1, 2]], { "content-length": "5" });

    await expect(fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), NO_WAIT)).rejects.toThrow(/incomplete/i);
    expect(cache.store.has(URL_A)).toBe(false);
  });

  it("rejects a failed HTTP response without retrying or storing anything", async () => {
    const cache = fakeCache();
    const fetchFn = vi.fn(async () => new Response("nope", { status: 404 }));

    await expect(fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), NO_WAIT)).rejects.toThrow(/404/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(cache.store.size).toBe(0);
  });

  describe("large files", () => {
    const opts = { ...NO_WAIT, partBytes: 4 };

    it("stores parts of the part size and a manifest entry carrying the total size and part count", async () => {
      const cache = fakeCache();
      const fetchFn = async () => chunked([[1, 2, 3], [4, 5, 6, 7, 8], [9, 10]], { "content-length": "10" });

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), opts);

      expect([...data]).toEqual(bytes(10));
      expect([...cache.store.keys()].sort()).toEqual([URL_A, `${URL_A}.part-0`, `${URL_A}.part-1`, `${URL_A}.part-2`]);
      expect(cache.store.get(URL_A)?.headers.get("content-length")).toBe("10");
      expect(cache.store.get(URL_A)?.headers.get("x-parts")).toBe("3");
      expect(cache.store.get(`${URL_A}.part-2`)?.body.byteLength).toBe(2);
    });

    it("reads a stored multi-part file back without fetching", async () => {
      const cache = fakeCache();
      await fetchFile(cache, URL_A, () => {}, asFetch(async () => chunked([bytes(10)], { "content-length": "10" })), opts);
      const fetchFn = vi.fn();
      const progress: [number, number][] = [];

      const data = await fetchFile(cache, URL_A, (l, t) => progress.push([l, t]), asFetch(fetchFn), opts);

      expect([...data]).toEqual(bytes(10));
      expect(fetchFn).not.toHaveBeenCalled();
      expect(progress).toEqual([[10, 10]]);
    });

    it("downloads again when a part has gone missing", async () => {
      const cache = fakeCache();
      await fetchFile(cache, URL_A, () => {}, asFetch(async () => chunked([bytes(10)], { "content-length": "10" })), opts);
      cache.store.delete(`${URL_A}.part-1`);
      const fetchFn = vi.fn(async () => chunked([bytes(10)], { "content-length": "10" }));

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), opts);

      expect([...data]).toEqual(bytes(10));
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(cache.store.has(`${URL_A}.part-1`)).toBe(true);
    });

    it("writes no manifest when the download fails, so the file never looks downloaded", async () => {
      const cache = fakeCache();
      const fetchFn = async () => dropping([[1, 2, 3, 4, 5]], { "content-length": "10" });

      await expect(fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), { ...opts, maxRetries: 0 })).rejects.toThrow(/network error/);
      expect(cache.store.has(URL_A)).toBe(false);
    });
  });

  describe("when the connection drops mid-download", () => {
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

      const data = await fetchFile(cache, URL_A, (l, t) => progress.push([l, t]), asFetch(fetchFn), NO_WAIT);

      expect(calls).toEqual([undefined, "bytes=3-"]);
      expect([...data]).toEqual([1, 2, 3, 4, 5]);
      expect(progress.at(-1)).toEqual([5, 5]);
    });

    it("starts over when the server ignores the Range request", async () => {
      const cache = fakeCache();
      let call = 0;
      const fetchFn = async () =>
        ++call === 1 ? dropping([[1, 2, 3]], { "content-length": "5" }) : chunked([[1, 2, 3, 4, 5]], { "content-length": "5" });

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), NO_WAIT);

      expect([...data]).toEqual([1, 2, 3, 4, 5]);
    });

    it("gives up after the retry limit and stores nothing", async () => {
      const cache = fakeCache();
      const fetchFn = vi.fn(async () => dropping([[1]], { "content-length": "5" }));

      await expect(fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), { retryDelayMs: 0, maxRetries: 2 })).rejects.toThrow(/network error/);
      expect(fetchFn).toHaveBeenCalledTimes(3);
      expect(cache.store.size).toBe(0);
    });
  });

  describe("retry budget", () => {
    it("counts only consecutive failures without progress, so a long file can resume many times", async () => {
      const cache = fakeCache();
      const calls: (string | undefined)[] = [];
      // Each connection delivers one more byte, then drops. Five bytes need four resumes.
      const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get("range") ?? undefined;
        calls.push(range);
        const from = range ? Number(/bytes=(\d+)-/.exec(range)?.[1]) : 0;
        if (from === 4) return chunked([[5]], { "content-length": "1", "content-range": "bytes 4-4/5" }, 206);
        const headers: Record<string, string> = range ? { "content-length": String(5 - from), "content-range": `bytes ${from}-4/5` } : { "content-length": "5" };
        const res = dropping([[from + 1]], headers);
        return range ? new Response(res.body, { headers, status: 206 }) : res;
      });

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), { retryDelayMs: 0, maxRetries: 1 });

      expect([...data]).toEqual([1, 2, 3, 4, 5]);
      expect(calls).toEqual([undefined, "bytes=1-", "bytes=2-", "bytes=3-", "bytes=4-"]);
    });

    it.each([408, 429, 500, 503])("retries a %i response and then succeeds", async (status) => {
      const cache = fakeCache();
      let call = 0;
      const fetchFn = vi.fn(async () => (++call === 1 ? new Response("busy", { status }) : chunked([[1, 2]], { "content-length": "2" })));

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), NO_WAIT);

      expect([...data]).toEqual([1, 2]);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it("gives up on a server error that never clears", async () => {
      const cache = fakeCache();
      const fetchFn = vi.fn(async () => new Response("busy", { status: 503 }));

      await expect(fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), { retryDelayMs: 0, maxRetries: 2 })).rejects.toThrow(/503/);
      expect(fetchFn).toHaveBeenCalledTimes(3);
    });
  });

  describe("resuming a download from an earlier attempt", () => {
    const opts = { ...NO_WAIT, partBytes: 4 };
    const putPart = (cache: ReturnType<typeof fakeCache>, i: number, data: number[]) =>
      cache.put(`${URL_A}.part-${i}`, new Response(new Uint8Array(data), { headers: { "content-length": String(data.length) } }));

    it("continues after the full parts already in the cache instead of starting over", async () => {
      const cache = fakeCache();
      await putPart(cache, 0, [1, 2, 3, 4]);
      await putPart(cache, 1, [5, 6, 7, 8]);
      const calls: (string | undefined)[] = [];
      const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push(new Headers(init?.headers).get("range") ?? undefined);
        return chunked([[9, 10]], { "content-length": "2", "content-range": "bytes 8-9/10" }, 206);
      });
      const progress: [number, number][] = [];

      const data = await fetchFile(cache, URL_A, (l, t) => progress.push([l, t]), asFetch(fetchFn), opts);

      expect(calls).toEqual(["bytes=8-"]);
      expect([...data]).toEqual(bytes(10));
      expect(progress[0]).toEqual([8, 10]);
      expect(cache.store.get(URL_A)?.headers.get("x-parts")).toBe("3");
      expect(cache.store.get(`${URL_A}.part-2`)?.body.byteLength).toBe(2);
    });

    it("ignores a trailing part that is not full size", async () => {
      const cache = fakeCache();
      await putPart(cache, 0, [1, 2, 3, 4]);
      await putPart(cache, 1, [5, 6]);
      const calls: (string | undefined)[] = [];
      const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push(new Headers(init?.headers).get("range") ?? undefined);
        return chunked([[5, 6, 7, 8, 9, 10]], { "content-length": "6", "content-range": "bytes 4-9/10" }, 206);
      });

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), opts);

      expect(calls).toEqual(["bytes=4-"]);
      expect([...data]).toEqual(bytes(10));
    });

    it("starts over when the server ignores the Range request", async () => {
      const cache = fakeCache();
      await putPart(cache, 0, [1, 2, 3, 4]);
      const fetchFn = vi.fn(async () => chunked([bytes(10)], { "content-length": "10" }));

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), opts);

      expect([...data]).toEqual(bytes(10));
      expect(cache.store.get(URL_A)?.headers.get("x-parts")).toBe("3");
    });

    it("starts over when a counted part cannot be read back", async () => {
      const cache = fakeCache();
      await putPart(cache, 0, [9, 9, 9, 9]);
      const realMatch = cache.match.bind(cache);
      let reads = 0;
      cache.match = async (url: string) => (url === `${URL_A}.part-0` && ++reads > 1 ? undefined : realMatch(url));
      let call = 0;
      const fetchFn = vi.fn(async () =>
        ++call === 1
          ? chunked([[5, 6, 7, 8, 9, 10]], { "content-length": "6", "content-range": "bytes 4-9/10" }, 206)
          : chunked([bytes(10)], { "content-length": "10" }),
      );

      const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), opts);

      expect([...data]).toEqual(bytes(10));
    });
  });

  it("downloads a file with no content-length as one entry", async () => {
    const cache = fakeCache();
    const fetchFn = async () => chunked([[1, 2], [3]], {});

    const data = await fetchFile(cache, URL_A, () => {}, asFetch(fetchFn), NO_WAIT);

    expect([...data]).toEqual([1, 2, 3]);
    expect([...cache.store.keys()]).toEqual([URL_A]);
  });
});

describe("readBytes", () => {
  it("reads a body of known length into one array", async () => {
    expect([...(await readBytes(chunked([[1, 2], [3], [4, 5]], { "content-length": "5" })))]).toEqual([1, 2, 3, 4, 5]);
  });

  it("reads a body of unknown length", async () => {
    expect([...(await readBytes(chunked([[1, 2], [3]], {})))]).toEqual([1, 2, 3]);
  });

  it("fails when the body is longer than content-length", async () => {
    await expect(readBytes(chunked([[1, 2, 3]], { "content-length": "2" }))).rejects.toThrow(/longer than/i);
  });
});
