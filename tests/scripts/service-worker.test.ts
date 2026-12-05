import { describe, expect, it } from "vitest";
import { CACHE_PREFIX, precacheUrls, renderServiceWorker } from "../../scripts/service-worker";

const ORIGIN = "https://app.example";

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
}

/** Runs the generated worker against fake globals and returns its handlers and cache state. */
function load(urls: string[]) {
  const listeners = new Map<string, (e: unknown) => void>();
  const stores = new Map<string, Map<string, string>>([
    ["transformers-cache", new Map([["https://huggingface.co/x", "model"]])],
    [`${CACHE_PREFIX}old`, new Map()],
  ]);
  const fetched: string[] = [];
  const keyOf = (k: string | FakeRequest) => new URL(typeof k === "string" ? k : k.url, ORIGIN).href.split("?")[0] ?? "";
  const caches = {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, string>();
      stores.set(name, store);
      return {
        addAll: async (list: string[]) => list.forEach((u) => store.set(keyOf(u), `cached ${u}`)),
        match: async (k: string | FakeRequest) => store.get(keyOf(k)),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const self = {
    location: { href: `${ORIGIN}/sw.js`, origin: ORIGIN },
    addEventListener: (type: string, cb: (e: unknown) => void) => listeners.set(type, cb),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const fetch = async (r: FakeRequest) => {
    fetched.push(r.url);
    return `network ${r.url}`;
  };
  new Function("self", "caches", "fetch", renderServiceWorker(urls, "v1", "/"))(self, caches, fetch);
  const run = async (type: string): Promise<void> => {
    let p: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({ waitUntil: (x: Promise<unknown>) => (p = x) });
    await p;
  };
  const request = async (url: string, opts: Partial<FakeRequest> = {}): Promise<unknown> => {
    let response: Promise<unknown> | null = null;
    listeners.get("fetch")?.({
      request: { url, method: "GET", mode: "cors", ...opts },
      respondWith: (r: Promise<unknown>) => (response = r),
    });
    return response === null ? "not intercepted" : await response;
  };
  return { run, request, stores, fetched };
}

describe("precacheUrls", () => {
  it("maps index.html to the base, prefixes assets and leaves out sw.js", () => {
    expect(precacheUrls(["index.html", "sw.js", "assets/a.js", "assets/b.wasm"], "/")).toEqual([
      "/", "/assets/a.js", "/assets/b.wasm",
    ]);
  });
});

describe("generated service worker", () => {
  it("precaches on install and removes only its own old caches on activate", async () => {
    const sw = load(["/", "/assets/a.js"]);
    await sw.run("install");
    await sw.run("activate");
    expect([...sw.stores.keys()].sort()).toEqual([`${CACHE_PREFIX}v1`, "transformers-cache"]);
    expect([...(sw.stores.get(`${CACHE_PREFIX}v1`)?.keys() ?? [])]).toEqual([`${ORIGIN}/`, `${ORIGIN}/assets/a.js`]);
  });

  it("serves precached assets and navigations from the cache", async () => {
    const sw = load(["/", "/assets/a.js"]);
    await sw.run("install");
    expect(await sw.request(`${ORIGIN}/assets/a.js`)).toBe("cached /assets/a.js");
    expect(await sw.request(`${ORIGIN}/?x=1`, { mode: "navigate" })).toBe("cached /");
    expect(sw.fetched).toEqual([]);
  });

  it("falls back to the network for a navigation that is not cached yet", async () => {
    const sw = load(["/"]);
    expect(await sw.request(`${ORIGIN}/`, { mode: "navigate" })).toBe(`network ${ORIGIN}/`);
  });

  it("never intercepts cross-origin, non-GET or unlisted requests", async () => {
    const sw = load(["/", "/assets/a.js"]);
    await sw.run("install");
    expect(await sw.request("https://huggingface.co/onnx-community/x/resolve/r/model.onnx")).toBe("not intercepted");
    expect(await sw.request(`${ORIGIN}/assets/a.js`, { method: "POST" })).toBe("not intercepted");
    expect(await sw.request(`${ORIGIN}/other.json`)).toBe("not intercepted");
  });
});
