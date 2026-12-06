import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import { CATALOGUE, MODEL_IDS } from "../../src/models/catalogue";
import {
  cleanSelection,
  entryVariantKey,
  isVariantKey,
  latestEntryBackends,
  migrateClipModels,
  parseVariantKey,
  selectableVariants,
  shortModelLabel,
  sortVariants,
  VARIANT_KEYS,
  variantKey,
  variantParts,
  variantShortLabel,
  LOCAL_VARIANT_KEYS,
} from "../../src/models/variant";
import type { LocalVariantKey } from "../../src/types";

describe("variant keys", () => {
  it("formats and parses Whisper variants and Web Speech", () => {
    expect(variantKey("whisper-tiny.en", "wasm")).toBe("whisper-tiny.en@wasm");
    expect(parseVariantKey("whisper-large-v3-turbo@webgpu")).toEqual({ model: "whisper-large-v3-turbo", backend: "webgpu" });
    expect(parseVariantKey("web-speech")).toEqual({ model: "web-speech", backend: null });
  });

  it("rejects bare model ids, unknown backends and other values", () => {
    for (const v of ["whisper-tiny.en", "whisper-tiny.en@cpu", "web-speech@wasm", "bogus", 3, null, undefined]) {
      expect(parseVariantKey(v)).toBeNull();
      expect(isVariantKey(v)).toBe(false);
    }
  });

  it("lists every Whisper model on both backends, WebGPU first, then Web Speech", () => {
    expect(LOCAL_VARIANT_KEYS).toHaveLength(2 * (CATALOGUE.length - 1));
    expect(VARIANT_KEYS.slice(0, 2)).toEqual(["whisper-tiny.en@webgpu", "whisper-tiny.en@wasm"]);
    expect(VARIANT_KEYS.at(-1)).toBe("web-speech");
    for (const k of VARIANT_KEYS) expect(parseVariantKey(k)).not.toBeNull();
  });

  it("sorts and dedupes into display order", () => {
    expect(sortVariants(["web-speech", "whisper-base.en@wasm", "whisper-tiny.en@wasm", "whisper-base.en@wasm"])).toEqual([
      "whisper-tiny.en@wasm",
      "whisper-base.en@wasm",
      "web-speech",
    ]);
  });

  it("labels variants with a short name and backend tag", () => {
    expect(variantParts("whisper-tiny.en@webgpu")).toEqual({ name: "tiny.en", backend: "WebGPU" });
    expect(variantParts("web-speech")).toEqual({ name: "Web Speech", backend: null });
    expect(variantShortLabel("whisper-base.en@wasm")).toBe("base.en WASM");
  });
});

describe("catalogue-derived ids", () => {
  it("MODEL_IDS lists the catalogue ids in order and labels come from the entries", () => {
    expect(MODEL_IDS).toEqual(CATALOGUE.map((e) => e.id));
    for (const e of CATALOGUE) expect(shortModelLabel(e.id)).toBe(e.shortLabel);
  });

  it("ignores model ids this build does not know", () => {
    expect(parseVariantKey("moonshine-x@wasm")).toBeNull();
    expect(isVariantKey("moonshine-x@wasm")).toBe(false);
    expect(migrateClipModels(["moonshine-x", "moonshine-x@wasm", "whisper-tiny.en@wasm"], "wasm")).toEqual([
      "whisper-tiny.en@wasm",
    ]);
    const unknown = { model: "moonshine-x", backend: "wasm" } as unknown as Pick<LogEntry, "model" | "backend">;
    expect(() => sortVariants([entryVariantKey(unknown, "wasm")])).not.toThrow();
    expect(sortVariants([entryVariantKey(unknown, "wasm")])).toEqual([]);
  });
});

describe("entryVariantKey", () => {
  const e = (model: string, backend: string) => ({ model, backend }) as Pick<LogEntry, "model" | "backend">;
  it("uses the entry's backend, the legacy backend for n/a, and web-speech as is", () => {
    expect(entryVariantKey(e("whisper-tiny.en", "webgpu"), "wasm")).toBe("whisper-tiny.en@webgpu");
    expect(entryVariantKey(e("whisper-tiny.en", "n/a"), "webgpu")).toBe("whisper-tiny.en@webgpu");
    expect(entryVariantKey(e("web-speech", "n/a"), "wasm")).toBe("web-speech");
  });
});

describe("selectableVariants", () => {
  const states = (cached: LocalVariantKey[], downloading: LocalVariantKey[] = []) =>
    Object.fromEntries(
      LOCAL_VARIANT_KEYS.map((k) => [k, { cached: cached.includes(k), downloading: downloading.includes(k) ? 0.5 : null }]),
    );

  it("offers only downloaded variants, then Web Speech where supported", () => {
    const s = states(["whisper-base.en@wasm", "whisper-tiny.en@webgpu"]);
    expect(selectableVariants(s, { webgpu: true, webSpeech: true })).toEqual([
      "whisper-tiny.en@webgpu",
      "whisper-base.en@wasm",
      "web-speech",
    ]);
    expect(selectableVariants(s, { webgpu: true, webSpeech: false })).toEqual(["whisper-tiny.en@webgpu", "whisper-base.en@wasm"]);
  });

  it("never offers WebGPU variants without WebGPU, nor a variant mid-download", () => {
    const s = states(["whisper-tiny.en@webgpu", "whisper-tiny.en@wasm", "whisper-base.en@wasm"], ["whisper-base.en@wasm"]);
    expect(selectableVariants(s, { webgpu: false, webSpeech: false })).toEqual(["whisper-tiny.en@wasm"]);
  });

  it("offers nothing but Web Speech when nothing is downloaded", () => {
    expect(selectableVariants(states([]), { webgpu: true, webSpeech: true })).toEqual(["web-speech"]);
  });
});

describe("cleanSelection", () => {
  const offered = ["whisper-tiny.en@webgpu", "whisper-base.en@wasm", "web-speech"] as const;

  it("drops variants that are no longer offered (deleted) and keeps display order", () => {
    expect(cleanSelection(["web-speech", "whisper-small.en@wasm", "whisper-base.en@wasm"], [], "wasm", offered)).toEqual([
      "whisper-base.en@wasm",
      "web-speech",
    ]);
  });

  it("maps bare ids from older settings to the legacy backend, kept only if downloaded", () => {
    expect(cleanSelection([], ["whisper-tiny.en", "whisper-base.en"], "webgpu", offered)).toEqual(["whisper-tiny.en@webgpu"]);
    expect(cleanSelection([], ["whisper-tiny.en", "whisper-base.en"], "wasm", offered)).toEqual(["whisper-base.en@wasm"]);
  });

  it("selects nothing when nothing valid is selected", () => {
    expect(cleanSelection([], [], "wasm", offered)).toEqual([]);
  });
});

describe("migrateClipModels", () => {
  it("keeps variant keys and Web Speech, maps bare ids to the legacy backend and drops unknown values", () => {
    expect(migrateClipModels(["whisper-tiny.en", "web-speech", "whisper-base.en@wasm", "bogus"], "webgpu")).toEqual([
      "whisper-tiny.en@webgpu",
      "whisper-base.en@wasm",
      "web-speech",
    ]);
  });

  it("prefers the backend the clip's entries ran on, whatever is downloaded", () => {
    const backends = new Map([["whisper-tiny.en", "wasm"] as const]);
    expect(migrateClipModels(["whisper-tiny.en", "whisper-base.en"], "webgpu", backends)).toEqual([
      "whisper-tiny.en@wasm",
      "whisper-base.en@webgpu",
    ]);
  });

  it("returns migrated clips unchanged", () => {
    expect(migrateClipModels(["whisper-tiny.en@wasm"], "webgpu")).toEqual(["whisper-tiny.en@wasm"]);
  });
});

describe("latestEntryBackends", () => {
  it("records the latest named backend per clip and model, skipping n/a and Web Speech", () => {
    const es = [
      { clipId: "a", model: "whisper-tiny.en", backend: "webgpu" },
      { clipId: "a", model: "whisper-tiny.en", backend: "wasm" },
      { clipId: "a", model: "whisper-base.en", backend: "n/a" },
      { clipId: "b", model: "web-speech", backend: "n/a" },
    ] as Pick<LogEntry, "clipId" | "model" | "backend">[];
    const m = latestEntryBackends(es);
    expect(m.get("a")).toEqual(new Map([["whisper-tiny.en", "wasm"]]));
    expect(m.has("b")).toBe(false);
  });
});
