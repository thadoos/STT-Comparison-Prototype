import { describe, expect, it } from "vitest";
import { CACHE_PREFIX, precacheUrls, renderServiceWorker } from "../../scripts/service-worker";

const ORIGIN = "https://app.example";

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
}

/** Runs the generated worker against fake globals and returns its handlers and cache state. */
function load(urls: string[], opts: { version?: string; stores?: Map<string, Map<string, unknown>>; offline?: boolean } = {}) {
  const listeners = new Map<string, (e: unknown) => void>();
  const stores =
    opts.stores ??
    new Map<string, Map<string, unknown>>([
      ["transformers-cache", new Map([["https://huggingface.co/x", "model"]])],
      [`${CACHE_PREFIX}old`, new Map()],
    ]);
  const fetched: string[] = [];
  const keyOf = (k: string | FakeRequest) => new URL(typeof k === "string" ? k : k.url, ORIGIN).href.split("?")[0] ?? "";
  const caches = {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, unknown>();
      stores.set(name, store);
      return {
        addAll: async (list: string[]) => list.forEach((u) => store.set(keyOf(u), `cached ${u}`)),
        match: async (k: string | FakeRequest) => store.get(keyOf(k)),
        put: async (k: string | FakeRequest, v: unknown) => void store.set(keyOf(k), v),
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
    if (opts.offline) throw new TypeError("offline");
    return `network ${r.url}`;
  };
  new Function("self", "caches", "fetch", "Response", renderServiceWorker(urls, opts.version ?? "v1", "/"))(self, caches, fetch, Response);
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
  it("precaches on install and prunes unknown old caches on activate", async () => {
    const sw = load(["/", "/assets/a.js"]);
    await sw.run("install");
    await sw.run("activate");
    expect([...sw.stores.keys()].sort()).toEqual([`${CACHE_PREFIX}v1`, "stt-meta", "transformers-cache"]);
    expect([...(sw.stores.get(`${CACHE_PREFIX}v1`)?.keys() ?? [])]).toEqual([`${ORIGIN}/`, `${ORIGIN}/assets/a.js`]);
  });

  it("serves precached assets from the cache", async () => {
    const sw = load(["/", "/assets/a.js"]);
    await sw.run("install");
    expect(await sw.request(`${ORIGIN}/assets/a.js`)).toBe("cached /assets/a.js");
    expect(sw.fetched).toEqual([]);
  });

  it("loads navigations from the network first", async () => {
    const sw = load(["/"]);
    await sw.run("install");
    expect(await sw.request(`${ORIGIN}/?x=1`, { mode: "navigate" })).toBe(`network ${ORIGIN}/?x=1`);
  });

  it("falls back to the cached navigation key when offline", async () => {
    const sw = load(["/"], { offline: true });
    await sw.run("install");
    expect(await sw.request(`${ORIGIN}/?x=1`, { mode: "navigate" })).toBe("cached /");
  });

  it("keeps the previous cache and serves its assets to an old page", async () => {
    const stores = new Map<string, Map<string, unknown>>([["transformers-cache", new Map([["https://huggingface.co/x", "model"]])]]);
    const v1 = load(["/", "/assets/old.js"], { version: "v1", stores });
    await v1.run("install");
    await v1.run("activate");
    const v2 = load(["/", "/assets/new.js"], { version: "v2", stores });
    await v2.run("install");
    await v2.run("activate");
    expect(await v2.request(`${ORIGIN}/assets/old.js`)).toBe("cached /assets/old.js");
    expect(await v2.request(`${ORIGIN}/assets/new.js`)).toBe("cached /assets/new.js");
    expect(v2.fetched).toEqual([]);
  });

  it("deletes only caches older than the previous one and never transformers-cache", async () => {
    const stores = new Map<string, Map<string, unknown>>([["transformers-cache", new Map([["https://huggingface.co/x", "model"]])]]);
    for (const v of ["v1", "v2", "v3"]) {
      const sw = load(["/"], { version: v, stores });
      await sw.run("install");
      await sw.run("activate");
    }
    expect([...stores.keys()].sort()).toEqual([`${CACHE_PREFIX}v2`, `${CACHE_PREFIX}v3`, "stt-meta", "transformers-cache"]);
    expect(stores.get("transformers-cache")?.get("https://huggingface.co/x")).toBe("model");
  });

  it("falls back to the network for assets cached nowhere and ignores cross-origin and non-GET", async () => {
    const sw = load(["/", "/assets/a.js"]);
    await sw.run("install");
    expect(await sw.request(`${ORIGIN}/other.json`)).toBe(`network ${ORIGIN}/other.json`);
    expect(await sw.request("https://huggingface.co/onnx-community/x/resolve/r/model.onnx")).toBe("not intercepted");
    expect(await sw.request(`${ORIGIN}/assets/a.js`, { method: "POST" })).toBe("not intercepted");
  });
});
