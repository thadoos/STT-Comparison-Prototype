import { describe, expect, it } from "vitest";
import type { LogEntry } from "../../src/log/schema";
import type { RunState } from "../../src/queue/runner";
import { latestWebSpeechText, statusSummary } from "../../src/ui/queue-text";
import type { RowData } from "../../src/ui/result-rows";

const entry = (patch: Record<string, unknown>): LogEntry =>
  ({ model: "whisper-tiny.en", run: { warmup: false }, error: null, finalText: "", output: { suspectEmpty: false }, ...patch }) as unknown as LogEntry;
const run = (status: RunState["status"]): RunState => ({ clipId: "c", variant: "whisper-tiny.en@wasm", status, interimText: "" });
const row = (patch: Partial<RowData>): RowData => ({ variant: "whisper-tiny.en@wasm", run: undefined, entry: undefined, ...patch });

describe("latestWebSpeechText", () => {
  it("returns the last Web Speech transcript, trimmed", () => {
    const es = [
      entry({ model: "web-speech", finalText: "old" }),
      entry({ model: "web-speech", finalText: "  hello world  " }),
      entry({ model: "whisper-tiny.en", finalText: "other model" }),
    ];
    expect(latestWebSpeechText(es)).toBe("hello world");
  });

  it("ignores warm-up and failed runs and gives an empty string when there is none", () => {
    expect(latestWebSpeechText([])).toBe("");
    expect(latestWebSpeechText([entry({ model: "web-speech", finalText: "x", run: { warmup: true } })])).toBe("");
    expect(latestWebSpeechText([entry({ model: "web-speech", finalText: "x", error: { kind: "other", message: "m" } })])).toBe("");
  });
});

describe("statusSummary", () => {
  it("counts rows by state, skipping empty counts", () => {
    const rows = [
      row({ entry: entry({}) }),
      row({ entry: entry({}) }),
      row({}),
      row({ run: run("queued") }),
      row({ run: run("running") }),
      row({ entry: entry({ error: { kind: "other", message: "m" } }) }),
      row({ entry: entry({ output: { suspectEmpty: true } }) }),
    ];
    expect(statusSummary(rows)).toBe("1 running, 2 waiting, 2 done, 1 empty, 1 failed");
  });

  it("is empty with no rows and ignores a Web Speech row with no result", () => {
    expect(statusSummary([])).toBe("");
    expect(statusSummary([row({ variant: "web-speech" })])).toBe("");
  });
});
