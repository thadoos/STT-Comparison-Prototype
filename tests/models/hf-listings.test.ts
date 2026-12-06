import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { approxSizeMb, getEntry, requiredFiles, selectDtype } from "../../src/models/catalogue";
import { LOCAL_BACKENDS, type LocalModelId } from "../../src/types";

/**
 * Pinned snapshots of each repo's file listing (sizes in bytes) and head commit, fetched from
 * the HuggingFace API when the model was added. Tests never touch the network.
 */
interface Listing {
  repo: string;
  sha: string;
  files: Record<string, number>;
}

const FIXTURES: Partial<Record<LocalModelId, string>> = {
  "distil-small.en": "onnx-community_distil-small.en",
  "distil-large-v3.5": "onnx-community_distil-large-v3.5-ONNX",
  "moonshine-tiny": "onnx-community_moonshine-tiny-ONNX",
  "moonshine-base": "onnx-community_moonshine-base-ONNX",
  "parakeet-tdt-0.6b-v3": "istupakov_parakeet-tdt-0.6b-v3-onnx",
};

function listing(id: LocalModelId): Listing {
  return JSON.parse(readFileSync(`tests/fixtures/hf-${FIXTURES[id]}.json`, "utf8")) as Listing;
}

const IDS = Object.keys(FIXTURES) as LocalModelId[];

describe.each(IDS)("%s against its pinned repo listing", (id) => {
  const entry = getEntry(id);
  const repoListing = listing(id);

  it("pins the repo and the listed head commit", () => {
    expect(entry.repo).toBe(repoListing.repo);
    expect(entry.revision).toBe(repoListing.sha);
  });

  describe.each(LOCAL_BACKENDS.flatMap((b) => [true, false].map((f16) => [b, f16] as const)))("on %s (shader-f16 %s)", (backend, f16) => {
    const dtype = selectDtype(id, backend, f16);
    const files = requiredFiles(id, dtype);

    it("only requires files the repo has", () => {
      for (const f of files) expect(repoListing.files, f).toHaveProperty([f]);
    });

    it("has a size estimate within 5 percent of the required files", () => {
      const total = files.reduce((n, f) => n + (repoListing.files[f] ?? 0), 0) / 1e6;
      const est = approxSizeMb(id, backend, f16);
      expect(est).not.toBeNull();
      expect(Math.abs((est as number) - total) / total).toBeLessThan(0.05);
    });
  });
});
