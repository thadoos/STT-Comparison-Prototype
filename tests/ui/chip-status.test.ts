import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import type { RunState } from "../../src/queue/runner";
import { chipStatus, rowsForClip, type RowData } from "../../src/ui/result-rows";
import type { Clip } from "../../src/types";

const run = (status: RunState["status"], progress?: number): RunState => ({
  clipId: "c",
  variant: "whisper-tiny.en@wasm",
  status,
  interimText: "",
  progress,
});

const entry = (patch: Record<string, unknown>): LogEntry =>
  ({ error: null, output: { suspectEmpty: false }, ...patch }) as unknown as LogEntry;

const row = (patch: Partial<RowData>): RowData => ({ variant: "whisper-tiny.en@wasm", run: undefined, entry: undefined, ...patch });

describe("chipStatus", () => {
  it("waits when nothing has run", () => {
    expect(chipStatus(row({}))).toEqual({ text: "Waiting", tone: "neutral" });
    expect(chipStatus(row({ run: run("queued") }))).toEqual({ text: "Waiting", tone: "neutral" });
  });

  it("shows progress while loading and running", () => {
    expect(chipStatus(row({ run: run("loading", 0.42) }))).toEqual({ text: "Loading 42%", tone: "busy" });
    expect(chipStatus(row({ run: run("loading") }))).toEqual({ text: "Loading", tone: "busy" });
    expect(chipStatus(row({ run: run("running") }))).toEqual({ text: "Running", tone: "busy" });
  });

  it("reports done, empty and error entries", () => {
    expect(chipStatus(row({ entry: entry({}) }))).toEqual({ text: "Done", tone: "ok" });
    expect(chipStatus(row({ entry: entry({ output: { suspectEmpty: true } }) }))).toEqual({ text: "Empty", tone: "warn" });
    expect(chipStatus(row({ entry: entry({ error: { kind: "other", message: "x" } }) }))).toEqual({
      text: "Error",
      tone: "error",
    });
  });
});

describe("rowsForClip", () => {
  const clip = { id: "c", index: 1, models: ["whisper-tiny.en@webgpu", "web-speech"] } as unknown as Clip;
  const e = (model: string, backend: string, warmup = false) =>
    ({ model, backend, run: { warmup }, error: null, output: { suspectEmpty: false } }) as unknown as LogEntry;

  it("gives one row per variant, so the same model on two backends is two rows", () => {
    const rows = rowsForClip(clip, {}, [e("whisper-tiny.en", "wasm"), e("whisper-tiny.en", "wasm", true)], "wasm");
    expect(rows.map((r) => r.variant)).toEqual(["whisper-tiny.en@webgpu", "whisper-tiny.en@wasm", "web-speech"]);
    expect(rows[0]?.entry).toBeUndefined();
    expect(rows[1]?.entry?.run.warmup).toBe(false);
  });

  it("puts older entries without a backend on the legacy backend", () => {
    const rows = rowsForClip(clip, {}, [e("whisper-tiny.en", "n/a")], "webgpu");
    expect(rows.map((r) => r.variant)).toEqual(["whisper-tiny.en@webgpu", "web-speech"]);
    expect(rows[0]?.entry).toBeDefined();
  });
});
