import { describe, expect, it } from "vitest";
import type { AppState } from "../../src/state/store";
import { EXPORT_BLOCKED_REASON, exportBlockedReason } from "../../src/ui/export-dialog";

describe("exportBlockedReason", () => {
  it("blocks export while the queue runs, with the reason", () => {
    expect(exportBlockedReason({ queueRunning: true } as AppState)).toBe(EXPORT_BLOCKED_REASON);
  });
  it("allows export when the queue is idle", () => {
    expect(exportBlockedReason({ queueRunning: false } as AppState)).toBeNull();
  });
});
