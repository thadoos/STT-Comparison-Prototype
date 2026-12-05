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

/** Source of the service worker: cache-first for the precached same-origin files, nothing else. */
export function renderServiceWorker(urls: string[], version: string, base: string): string {
  return `// Generated at build time. Do not edit.
const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const CACHE = CACHE_PREFIX + ${JSON.stringify(version)};
const NAVIGATION_KEY = ${JSON.stringify(base)};
const PRECACHE = ${JSON.stringify(urls)};
const PRECACHED = new Set(PRECACHE.map((u) => new URL(u, self.location.href).href));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Cross-origin requests (model files from Hugging Face) are left to the browser.
  if (url.origin !== self.location.origin) return;
  const navigate = request.mode === "navigate";
  if (!navigate && !PRECACHED.has(url.origin + url.pathname)) return;
  event.respondWith(
    caches
      .open(CACHE)
      // Cached responses keep their headers, including COOP and COEP on the page.
      .then((cache) => cache.match(navigate ? NAVIGATION_KEY : request, { ignoreSearch: true }))
      .then((hit) => hit || fetch(request)),
  );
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
