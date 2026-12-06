import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import type { RunState } from "../../src/queue/runner";
import { chipStatus, type RowData } from "../../src/ui/result-rows";

const run = (status: RunState["status"], progress?: number): RunState => ({
  clipId: "c",
  model: "whisper-tiny.en",
  status,
  interimText: "",
  progress,
});

const entry = (patch: Record<string, unknown>): LogEntry =>
  ({ error: null, output: { suspectEmpty: false }, ...patch }) as unknown as LogEntry;

const row = (patch: Partial<RowData>): RowData => ({ model: "whisper-tiny.en", run: undefined, entry: undefined, ...patch });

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
