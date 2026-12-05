import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Plugin } from "vite";

export const SW_FILE = "sw.js";
/** Prefix of the app's own caches. Other caches (Transformers.js "transformers-cache") are never touched. */
export const CACHE_PREFIX = "stt-app-";

/**
 * Precache list for the built files (paths relative to the output folder, `/` separated).
 * `index.html` is cached under the base URL, which serves every navigation; `sw.js` is left out.
 */
export function precacheUrls(files: string[], base: string): string[] {
  const urls = files
    .filter((f) => f !== SW_FILE)
    .map((f) => (f === "index.html" ? base : `${base}${f}`));
  return [...new Set(urls)].sort();
}

/** Source of the service worker: network-first navigations, cache-first same-origin assets. */
export function renderServiceWorker(urls: string[], version: string, base: string): string {
  return `// Generated at build time. Do not edit.
const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const CACHE = CACHE_PREFIX + ${JSON.stringify(version)};
const NAVIGATION_KEY = ${JSON.stringify(base)};
const PRECACHE = ${JSON.stringify(urls)};
const META_CACHE = "stt-meta";
const META_KEY = "versions";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(prune().then(() => self.clients.claim()));
});

// Install order of the versions is kept in a dedicated cache. The current and the immediately
// previous app cache survive, so a page still open on the old version keeps its lazy assets.
async function prune() {
  const meta = await caches.open(META_CACHE);
  const stored = await meta.match(META_KEY);
  let order = [];
  try {
    order = stored ? await stored.json() : [];
  } catch (e) {
    order = [];
  }
  order = order.filter((name) => name !== CACHE);
  order.push(CACHE);
  const keep = new Set(order.slice(-2));
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && !keep.has(k)).map((k) => caches.delete(k)));
  await meta.put(META_KEY, new Response(JSON.stringify([...keep])));
}

// Looks in the current cache first, then in every other app cache. Never touches other caches.
async function matchApp(request) {
  const keys = (await caches.keys()).filter((k) => k.startsWith(CACHE_PREFIX));
  keys.sort((a, b) => (a === CACHE ? -1 : b === CACHE ? 1 : 0));
  for (const key of keys) {
    const hit = await (await caches.open(key)).match(request, { ignoreSearch: true });
    if (hit) return hit;
  }
  return undefined;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Cross-origin requests (model files from Hugging Face) are left to the browser.
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    // Network-first so a deploy is picked up at once; the cached page is only the offline fallback.
    event.respondWith(fetch(request).catch(() => matchApp(NAVIGATION_KEY).then((hit) => hit || Response.error())));
    return;
  }
  // Cached responses keep their headers, including COOP and COEP on the page.
  // Assets of a previous version (still referenced by an open page) are found in the older cache.
  event.respondWith(matchApp(request).then((hit) => hit || fetch(request)));
});
`;
}

/** Every file under `root`, as `/` separated paths relative to it. */
function listFiles(root: string, dir: string = root): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(root, path));
    else out.push(relative(root, path).split(sep).join("/"));
  }
  return out;
}

/**
 * Writes `sw.js` into the build output after the bundle is written. The version is a hash of the
 * file list and contents, so every deploy with changed files installs a new cache.
 */
export function serviceWorker(): Plugin {
  let base = "/";
  return {
    name: "stt-service-worker",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    writeBundle(options) {
      const dir = options.dir;
      if (!dir) return;
      const files = listFiles(dir).filter((f) => f !== SW_FILE);
      const hash = createHash("sha256");
      for (const f of [...files].sort()) hash.update(f).update(readFileSync(join(dir, f)));
      const version = hash.digest("hex").slice(0, 16);
      writeFileSync(join(dir, SW_FILE), renderServiceWorker(precacheUrls(files, base), version, base));
    },
  };
}
