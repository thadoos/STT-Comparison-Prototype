import { parseResults, planImport } from "../log/import";
import { legacyOf, type AppState, type Store } from "../state/store";
import * as db from "../store/db";
import { choiceDialog } from "./dialog";
import { h } from "./dom";

export const IMPORT_BLOCKED_REASON = "Import is available when recording and processing have finished.";

/** Why import is unavailable, or null. Clip numbers and runs in progress would clash with it. */
function importBlockedReason(s: AppState): string | null {
  return s.recording || s.queueRunning || s.liveActive ? IMPORT_BLOCKED_REASON : null;
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Merges one results file into storage and state; returns what to tell the tester. */
export async function importFile(
  store: Store<AppState>,
  file: File,
  /** Ids of clips deleted in this session, whose edits and runs are dropped; imported ones leave it. */
  deleted: Set<string>,
): Promise<string> {
  const why = importBlockedReason(store.get());
  if (why !== null) return why;
  try {
    const results = parseResults(await file.text());
    const s = store.get();
    const plan = planImport(results, s.clips, s.entries.map((x) => x.entry), legacyOf(s));
    if (plan.clips.length === 0 && plan.entries.length === 0) return "Nothing new to import.";
    await db.importResults(plan.clips, plan.entries);
    const entries = await db.listEntries();
    for (const clip of plan.clips) deleted.delete(clip.id);
    store.set((now) => ({ clips: [...now.clips, ...plan.clips], entries }));
    return `Imported ${count(plan.clips.length, "clip")} and ${count(plan.entries.length, "result")}.`;
  } catch (err) {
    return `Import failed. ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Asks for a results file made by the JSON export and merges it. */
export function openImport(store: Store<AppState>, announce: (message: string) => void, deleted: Set<string>): void {
  const report = (message: string): void => {
    announce(message);
    void choiceDialog("Import", h("p", null, message), [], "Close");
  };
  const why = importBlockedReason(store.get());
  if (why !== null) {
    report(why);
    return;
  }
  const input = h("input", { type: "file", accept: ".json,application/json" });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) void importFile(store, file, deleted).then(report);
  });
  input.click();
}
