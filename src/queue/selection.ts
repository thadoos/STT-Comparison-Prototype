export type SelectAllState = "none" | "some" | "all";

/** Whether none, some or all of `ids` are in `selected`. */
export function selectAllState(selected: ReadonlySet<string>, ids: readonly string[]): SelectAllState {
  const n = ids.filter((id) => selected.has(id)).length;
  if (n === 0) return "none";
  return n === ids.length ? "all" : "some";
}

/** The selection after pressing "select all": everything, or nothing when everything was selected. */
export function toggleAll(selected: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  return selectAllState(selected, ids) === "all" ? new Set() : new Set(ids);
}

/** The selection without clips that were deleted. */
export function pruneSelection(selected: ReadonlySet<string>, liveIds: readonly string[]): Set<string> {
  const live = new Set(liveIds);
  return new Set([...selected].filter((id) => live.has(id)));
}

/** Re-running waits while a recording, a processing run or a live session is using the models. */
export function bulkRerunBlocked(s: { recording: boolean; queueRunning: boolean; liveActive: boolean }): boolean {
  return s.recording || s.queueRunning || s.liveActive;
}
