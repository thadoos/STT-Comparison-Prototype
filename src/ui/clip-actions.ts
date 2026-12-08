import { syncWithClip } from "../log/entry";
import type { LogEntry } from "../log/schema";
import { isLocalVariantKey, variantShortLabel } from "../models/variant";
import { variantsToRun } from "../queue/pending";
import type { QueueRunner } from "../queue/runner";
import { legacyOf, type AppState, type Store } from "../state/store";
import * as db from "../store/db";
import type { Clip, ClipTags } from "../types";
import type { ClipActions } from "./clip-list";
import { confirmDialog } from "./dialog";

export interface ClipActionDeps {
  store: Store<AppState>;
  runner: QueueRunner;
  announce(message: string): void;
  /** Shared with the runner wiring: output for these clips is dropped. */
  deleted: Set<string>;
  startRunner(): void;
}

const EDIT_DEBOUNCE_MS = 400;

/** Writes to the clipboard, falling back to a hidden textarea where the async API is missing or refused. */
export async function copyToClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall through to the legacy path.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    if (!document.execCommand("copy")) throw new Error("Copy command failed");
  } finally {
    area.remove();
  }
}

/** Play, edit, re-run and delete for clip cards. */
export function createClipActions(deps: ClipActionDeps): {
  actions: ClipActions;
  stopPlayback(): void;
  setFallbackFocus(focus: () => void): void;
} {
  const { store, runner, announce, deleted } = deps;
  const audio = new Audio();
  let url: string | null = null;
  let fallbackFocus: (() => void) | null = null;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function stopPlayback(): void {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (url) URL.revokeObjectURL(url);
    url = null;
    if (store.get().playingClipId !== null) store.set({ playingClipId: null });
  }
  audio.addEventListener("ended", stopPlayback);
  audio.addEventListener("error", () => {
    if (url === null) return;
    stopPlayback();
    announce("The clip could not be played.");
  });

  function play(clip: Clip): void {
    const wasPlaying = store.get().playingClipId === clip.id;
    stopPlayback();
    if (wasPlaying || clip.wav === null) return;
    url = URL.createObjectURL(clip.wav);
    audio.src = url;
    store.set({ playingClipId: clip.id });
    audio.play().catch((err: unknown) => {
      stopPlayback();
      announce(`The clip could not be played. ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /**
   * Applies a change to the clip in state at once (so concurrent edits compose), then persists
   * the clip and every log entry for it, recomputing accuracy and copying tags.
   */
  async function applyChange(clipId: string, patch: Partial<Pick<Clip, "referenceText" | "tags">>): Promise<void> {
    if (deleted.has(clipId)) return;
    const changed: { key: number; entry: LogEntry }[] = [];
    let updated: Clip | undefined;
    store.set((s) => {
      const current = s.clips.find((c) => c.id === clipId);
      if (!current) return {};
      const clip: Clip = { ...current, ...patch };
      updated = clip;
      const entries = s.entries.map((x) => {
        if (x.entry.clipId !== clipId) return x;
        const entry = syncWithClip(x.entry, clip);
        if (entry === x.entry) return x;
        const next = { key: x.key, entry };
        changed.push(next);
        return next;
      });
      return { clips: s.clips.map((c) => (c.id === clipId ? clip : c)), entries };
    });
    if (!updated) return;
    try {
      await db.putClip(updated);
      for (const x of changed) await db.putEntry(x.key, x.entry);
    } catch (err) {
      announce(`The change could not be saved. ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function debounce(key: string, fn: () => void): void {
    const t = timers.get(key);
    if (t !== undefined) clearTimeout(t);
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        fn();
      }, EDIT_DEBOUNCE_MS),
    );
  }

  function clearTimers(clipId: string): void {
    for (const [key, t] of timers) {
      if (key.startsWith(`${clipId}:`)) {
        clearTimeout(t);
        timers.delete(key);
      }
    }
  }

  const actions: ClipActions = {
    play,
    setReference(clip, text) {
      debounce(`${clip.id}:reference`, () => void applyChange(clip.id, { referenceText: text }));
    },
    useAsReference(clip, text) {
      const key = `${clip.id}:reference`;
      const t = timers.get(key);
      if (t !== undefined) clearTimeout(t);
      timers.delete(key);
      void applyChange(clip.id, { referenceText: text });
      announce(`Clip ${clip.index} reference text set.`);
    },
    copyText(text) {
      copyToClipboard(text).then(
        () => announce("Copied."),
        () => announce("Could not copy the text."),
      );
    },
    setTags(clip, tags: ClipTags) {
      // One debounce for all tags: the note is typed, and selects batch with it harmlessly.
      debounce(`${clip.id}:tags`, () => void applyChange(clip.id, { tags }));
    },
    rerun(clip) {
      const models = store.get().settings.selectedModels.filter(isLocalVariantKey);
      if (models.length === 0) {
        announce("Select at least one local model to re-run. Web Speech cannot re-run a saved clip.");
        return;
      }
      runner.enqueue(clip, models);
      deps.startRunner();
      announce(`Clip ${clip.index} queued for ${models.map(variantShortLabel).join(", ")}.`);
    },
    rerunMany(chosen, includeFinished) {
      const clips = chosen.filter((c) => c.wav !== null);
      if (clips.length === 0) {
        announce("Imported clips have no audio to run.");
        return;
      }
      const s = store.get();
      const models = s.settings.selectedModels.filter(isLocalVariantKey);
      if (models.length === 0) {
        announce("Select at least one local model to run. Web Speech cannot re-run a saved clip.");
        return;
      }
      const legacy = legacyOf(s);
      let queued = 0;
      for (const clip of clips) {
        const variants = variantsToRun(clip.id, models, s.runs, s.entries, legacy, includeFinished);
        if (variants.length === 0) continue;
        runner.enqueue(clip, variants);
        queued++;
      }
      if (queued === 0) {
        announce("Nothing to run: every selected model already has a result on those clips. Tick \"Also re-run finished models\" to run them again.");
        return;
      }
      deps.startRunner();
      announce(`${queued} ${queued === 1 ? "clip" : "clips"} queued for ${models.map(variantShortLabel).join(", ")}.`);
    },
    async remove(clip) {
      const ok = await confirmDialog(
        `Delete clip ${clip.index}?`,
        "This deletes the recording and its log entries from this device.",
        "Delete",
        { danger: true },
      );
      if (!ok) return;
      deleted.add(clip.id);
      runner.remove(clip.id);
      clearTimers(clip.id);
      if (store.get().playingClipId === clip.id) stopPlayback();
      await db.deleteClip(clip.id);
      const prefix = `${clip.id}:`;
      store.set((s) => ({
        clips: s.clips.filter((c) => c.id !== clip.id),
        entries: s.entries.filter((x) => x.entry.clipId !== clip.id),
        runs: Object.fromEntries(Object.entries(s.runs).filter(([k]) => !k.startsWith(prefix))),
      }));
      announce(`Clip ${clip.index} deleted.`);
      fallbackFocus?.();
    },
  };

  return {
    actions,
    stopPlayback,
    setFallbackFocus(focus) {
      fallbackFocus = focus;
    },
  };
}
