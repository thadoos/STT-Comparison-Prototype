import { buildZip, downloadBlob, exportFilename, toCsvFile, toJson } from "../log/export";
import type { AppState, Store } from "../state/store";
import * as db from "../store/db";
import { choiceDialog, type DialogBlock } from "./dialog";
import { h } from "./dom";

/** Shown while export is unavailable. */
export const EXPORT_BLOCKED_REASON = "Export is available when the queue has finished running.";

/** Why export is unavailable, or null. Runs in progress would be missing from the export. */
export function exportBlockedReason(s: AppState): string | null {
  return s.queueRunning ? EXPORT_BLOCKED_REASON : null;
}

/** Consent notice, then JSON, CSV or ZIP export of everything stored (spec section 13.2). */
export async function openExport(store: Store<AppState>, announce: (message: string) => void): Promise<void> {
  const block: DialogBlock = {
    reason: () => exportBlockedReason(store.get()),
    subscribe: (cb) => store.subscribe(cb),
  };
  const body = h(
    "div",
    null,
    h("p", null, "Exports stay on this device. Nothing is uploaded. Files contain your voice recordings and transcripts."),
    h(
      "ul",
      null,
      h("li", null, "JSON: the log, one object per run."),
      h("li", null, "CSV: the log, one row per run."),
      h("li", null, "ZIP: both logs and every clip as a WAV file."),
    ),
  );
  const format = await choiceDialog("Export", body, [
    { value: "json", label: "JSON", primary: true },
    { value: "csv", label: "CSV", primary: true },
    { value: "zip", label: "ZIP", primary: true },
  ], "Cancel", block);
  if (format === null) return;
  const why = block.reason();
  if (why !== null) {
    announce(why);
    return;
  }
  try {
    const entries = (await db.listEntries()).map((x) => x.entry);
    const sessionId = store.get().sessionId;
    if (format === "json") {
      downloadBlob(new Blob([toJson(entries)], { type: "application/json" }), exportFilename(sessionId, "json"));
    } else if (format === "csv") {
      downloadBlob(new Blob([toCsvFile(entries)], { type: "text/csv;charset=utf-8" }), exportFilename(sessionId, "csv"));
    } else {
      announce("Preparing the ZIP file.");
      downloadBlob(await buildZip(entries, await db.listClips()), exportFilename(sessionId, "zip"));
    }
    announce(`Exported ${entries.length} log ${entries.length === 1 ? "entry" : "entries"} as ${format.toUpperCase()}.`);
  } catch (err) {
    announce(`Export failed. ${err instanceof Error ? err.message : String(err)}`);
  }
}
