import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { localGit, resolveAppVersion } from "./scripts/app-version";
import { devSamples } from "./scripts/dev-samples";
import { serviceWorker } from "./scripts/service-worker";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8")) as {
  version: string;
  dependencies: Record<string, string>;
};

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [devSamples(fileURLToPath(new URL("./dev-samples", import.meta.url))), serviceWorker()],
  define: {
    __APP_VERSION__: JSON.stringify(resolveAppVersion(pkg.version, process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.COMMIT_REF, localGit)),
    __TRANSFORMERS_VERSION__: JSON.stringify(pkg.dependencies["@huggingface/transformers"]),
    __ONNXRUNTIME_VERSION__: JSON.stringify(pkg.dependencies["onnxruntime-web"]),
  },
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@huggingface/transformers"] },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
