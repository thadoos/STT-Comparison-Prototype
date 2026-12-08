import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { buildEntry } from "../../src/log/entry";
import { buildZip, CSV_BOM, CSV_COLUMNS, exportFilename, toCsv, toCsvFile, toJson } from "../../src/log/export";
import type { LogEntry } from "../../src/log/schema";
import { DEFAULT_TAGS, type Clip } from "../../src/types";

function makeClip(index = 1, referenceText = "turn on the light"): Clip {
  return {
    id: `c${index}`, sessionId: "s1", index, createdAt: "2026-12-05T00:00:00Z", wav: new Blob([new Uint8Array([1, 2, 3, 4])]),
    stats: { durationMs: 2000, peak: 0.5, rmsDbfs: -20, clipped: false, tooQuiet: false },
    capture: { echoCancellation: true, noiseSuppression: null, autoGainControl: false, sampleRate: 16000, nativeSampleRate: 48000 },
    referenceText, tags: { ...DEFAULT_TAGS }, models: [],
  };
}

function makeEntry(over: { finalText?: string; error?: LogEntry["error"]; clip?: Clip } = {}): LogEntry {
  return buildEntry({
    sessionId: "abcdef12-0000", clip: over.clip ?? makeClip(), model: "whisper-tiny.en", engine: "local", backend: "wasm",
    backendDetail: { dtype: { encoder_model: "q8" }, threads: 4, crossOriginIsolated: true, processing: null, backendPreference: "wasm" },
    mode: "replay",
    device: { userAgent: "ua", platform: "p", memoryGb: 8, cores: 4, webgpu: true, gpuAdapter: null, storagePersisted: false },
    run: { batchId: "b", order: 0, clipIndex: 1, warmup: false, concurrentRecording: false, timestamp: "t" },
    events: [{ type: "final", tMs: 5, text: "hi, there" }],
    finalText: over.finalText ?? "turn on the light",
    timings: { firstTextMs: null, processingMs: 500, generateMs: 400, modelLoadMs: 10, modelLoad: "cached" },
    output: { interimCount: 0, revisions: 0, confidence: null, suspectEmpty: false },
    error: over.error ?? null, modelVersion: "rev1",
  });
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cur); cur = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; i++; }
    else cur += ch;
  }
  return rows;
}

function leaves(value: unknown, path: string, out: string[]): void {
  const isMapLeaf = path === "backendDetail.dtype";
  if (typeof value === "object" && value !== null && !Array.isArray(value) && !isMapLeaf) {
    for (const [k, v] of Object.entries(value)) leaves(v, path === "" ? k : `${path}.${k}`, out);
  } else {
    out.push(path);
  }
}

describe("toJson", () => {
  it("parses back to equal entries", () => {
    const entries = [makeEntry(), makeEntry({ error: { kind: "crash", message: "boom" } })];
    expect(JSON.parse(toJson(entries))).toEqual(entries);
  });
});

describe("toCsv", () => {
  it("header contains timings.processingMs and accuracy.wer", () => {
    const header = toCsv([makeEntry()]).split("\r\n")[0] ?? "";
    expect(header.split(",")).toContain("timings.processingMs");
    expect(header.split(",")).toContain("accuracy.wer");
  });
  it("exports the resource measurements as columns and leaves them empty for older entries", () => {
    const resources = {
      heapStartMb: 10, heapPeakMb: 30, heapEndMb: 20, uaMemoryStartMb: 500, uaMemoryEndMb: 650,
      longTaskCount: 2, longTaskTotalMs: 140, longTaskMaxMs: 90, maxDriftMs: 120, slowFrames: 3,
      worstFrameMs: 110, cpuPressurePeak: "fair" as const, hiddenMs: 0,
    };
    const rows = parseCsv(toCsv([{ ...makeEntry(), resources }, makeEntry()]));
    const at = (row: string[] | undefined, col: string) => row?.[CSV_COLUMNS.indexOf(col)];
    expect(at(rows[1], "resources.heapPeakMb")).toBe("30");
    expect(at(rows[1], "resources.maxDriftMs")).toBe("120");
    expect(at(rows[1], "resources.cpuPressurePeak")).toBe("fair");
    expect(at(rows[1], "resources.uaMemoryEndMb")).toBe("650");
    expect(at(rows[2], "resources.maxDriftMs")).toBe("");
  });
  it("has accuracy.werPunct right after accuracy.wer", () => {
    expect(CSV_COLUMNS.indexOf("accuracy.werPunct")).toBe(CSV_COLUMNS.indexOf("accuracy.wer") + 1);
    const clip = makeClip(1, "What time is it?");
    const row = parseCsv(toCsv([makeEntry({ clip, finalText: "what time is it" })]))[1] ?? [];
    expect(Number(row[CSV_COLUMNS.indexOf("accuracy.wer")])).toBe(0);
    expect(Number(row[CSV_COLUMNS.indexOf("accuracy.werPunct")])).toBeCloseTo(0.2);
  });
  it("computes werPunct for old entries that lack it (CSV and JSON)", () => {
    const clip = makeClip(1, "What time is it?");
    const e = makeEntry({ clip, finalText: "what time is it" });
    const { werPunct: _drop, ...oldAccuracy } = e.accuracy;
    const old = { ...e, accuracy: oldAccuracy } as unknown as LogEntry;
    const row = parseCsv(toCsv([old]))[1] ?? [];
    expect(Number(row[CSV_COLUMNS.indexOf("accuracy.werPunct")])).toBeCloseTo(0.2);
    expect(JSON.parse(toJson([old]))[0].accuracy.werPunct).toBeCloseTo(0.2);
  });
  it("quotes a transcript containing a comma and a quote", () => {
    const csv = toCsv([makeEntry({ finalText: 'say "hi", please' })]);
    expect(csv).toContain('"say ""hi"", please"');
    expect(parseCsv(csv)[1]?.[CSV_COLUMNS.indexOf("finalText")]).toBe('say "hi", please');
  });
  it("has the backend preference column right after backend", () => {
    expect(CSV_COLUMNS.indexOf("backendDetail.backendPreference")).toBe(CSV_COLUMNS.indexOf("backend") + 1);
    const row = parseCsv(toCsv([makeEntry()]))[1] ?? [];
    expect(row[CSV_COLUMNS.indexOf("backendDetail.backendPreference")]).toBe("wasm");
  });
  it("uses CRLF, one row per entry, and empty cells for null", () => {
    const csv = toCsv([makeEntry(), makeEntry()]);
    const lines = csv.split("\r\n");
    expect(lines.filter((l) => l !== "")).toHaveLength(3);
    const row = parseCsv(csv)[1] ?? [];
    expect(row).toHaveLength(CSV_COLUMNS.length);
    expect(row[CSV_COLUMNS.indexOf("error.kind")]).toBe("");
    expect(row[CSV_COLUMNS.indexOf("timings.firstTextMs")]).toBe("");
  });
  it("serialises booleans as true/false and error columns when present", () => {
    const csv = toCsv([makeEntry({ error: { kind: "other", message: "bad" } })]);
    const row = parseCsv(csv)[1] ?? [];
    expect(row[CSV_COLUMNS.indexOf("run.warmup")]).toBe("false");
    expect(row[CSV_COLUMNS.indexOf("error.kind")]).toBe("other");
    expect(row[CSV_COLUMNS.indexOf("error.message")]).toBe("bad");
  });
  it("column list covers every leaf of a fully populated entry", () => {
    const entry: LogEntry = {
      ...makeEntry({ error: { kind: "other", message: "m" } }),
      resources: {
        heapStartMb: 1, heapPeakMb: 1, heapEndMb: 1, uaMemoryStartMb: 1, uaMemoryEndMb: 1, longTaskCount: 1,
        longTaskTotalMs: 1, longTaskMaxMs: 1, maxDriftMs: 1, slowFrames: 1, worstFrameMs: 1, cpuPressurePeak: "fair", hiddenMs: 0,
      },
    };
    const found: string[] = [];
    leaves(entry, "", found);
    expect([...CSV_COLUMNS].sort()).toEqual(found.sort());
    expect(new Set(CSV_COLUMNS).size).toBe(CSV_COLUMNS.length);
  });
});

describe("CSV formulas", () => {
  const column = (entry: LogEntry, name: string): string | undefined => parseCsv(toCsv([entry]))[1]?.[CSV_COLUMNS.indexOf(name)];

  it("prefixes text a spreadsheet would run as a formula", () => {
    for (const text of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) {
      expect(column(makeEntry({ finalText: text }), "finalText"), JSON.stringify(text)).toBe(`'${text}`);
    }
  });

  it("prefixes formulas hidden in non-text values of an imported entry", () => {
    const entry = makeEntry();
    const crafted = { ...entry, device: { ...entry.device, platform: ["=1+1"] } } as unknown as LogEntry;
    expect(column(crafted, "device.platform")).toBe("'=1+1");
  });

  it("leaves numbers and ordinary text alone", () => {
    const entry = makeEntry({ finalText: "a = b - c" });
    expect(column({ ...entry, timings: { ...entry.timings, processingMs: -5 } }, "timings.processingMs")).toBe("-5");
    expect(column(entry, "finalText")).toBe("a = b - c");
  });
});

describe("CSV BOM", () => {
  it("toCsv has no BOM; toCsvFile prepends one", () => {
    expect(toCsv([makeEntry()]).startsWith("schemaVersion,")).toBe(true);
    expect(toCsvFile([makeEntry()])).toBe(CSV_BOM + toCsv([makeEntry()]));
  });
  it("log.csv in the zip starts with the UTF-8 BOM bytes", async () => {
    const files = unzipSync(new Uint8Array(await (await buildZip([makeEntry()], [])).arrayBuffer()));
    expect(Array.from((files["log.csv"] ?? new Uint8Array()).slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  });
});

describe("exportFilename", () => {
  it("uses first 8 chars of session id and local time", () => {
    expect(exportFilename("abcdef1234567", "csv", new Date(2026, 11, 5, 9, 7))).toBe("stt-compare-abcdef12-20261205-0907.csv");
  });
});

describe("buildZip", () => {
  it("leaves clips without audio out of the ZIP", async () => {
    const blob = await buildZip([], [makeClip(1), { ...makeClip(2), wav: null }]);
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(Object.keys(files).filter((f) => f.startsWith("audio/"))).toEqual(["audio/clip-001-c1.wav"]);
  });

  it("contains log.json, log.csv and the clip at audio/<audio.file>", async () => {
    const entry = makeEntry();
    const blob = await buildZip([entry], [makeClip(1)]);
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    expect(entry.audio.file).toBe("clip-001-c1.wav");
    expect(Object.keys(files).sort()).toEqual(["audio/clip-001-c1.wav", "log.csv", "log.json"]);
    expect(Array.from(files[`audio/${entry.audio.file}`] ?? [])).toEqual([1, 2, 3, 4]);
    expect(JSON.parse(strFromU8(files["log.json"] ?? new Uint8Array()))).toHaveLength(1);
  });
});
