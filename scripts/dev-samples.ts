import { createReadStream, existsSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Plugin } from "vite";

/** URL prefix of development samples. */
export const DEV_SAMPLES_PREFIX = "/dev-samples/";

/**
 * Serves `dev-samples/*.wav` at `/dev-samples/` from the development server only. The folder is
 * outside `public/`, so samples are never copied into production builds.
 */
export function devSamples(dir: string): Plugin {
  return {
    name: "stt-dev-samples",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0] ?? "";
        if (!path.startsWith(DEV_SAMPLES_PREFIX)) return next();
        // basename() keeps requests inside the samples folder.
        const name = basename(decodeURIComponent(path.slice(DEV_SAMPLES_PREFIX.length)));
        const file = resolve(dir, name);
        if (!name.endsWith(".wav") || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        res.setHeader("Content-Type", "audio/wav");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        createReadStream(file).pipe(res);
      });
    },
  };
}
