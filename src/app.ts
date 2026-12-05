import { detectBackend, getDeviceInfo } from "./device/device-info";
import { isWebSpeechSupported } from "./engines/web-speech/web-speech-engine";
import { WhisperEngine } from "./engines/whisper/whisper-engine";
import { syncWithClip } from "./log/entry";
import type { DeviceInfo, LogEntry } from "./log/schema";
import { getEntry } from "./models/catalogue";
import { QueueRunner, type RunState } from "./queue/runner";
import { createStore, runKey, waitUntil, type AppState, type ModelState, type Store } from "./state/store";
import * as db from "./store/db";
import { loadSettings, saveSettings } from "./store/settings";
import { MODEL_IDS, type Clip, type ModelId, type Settings } from "./types";
import { createClipActions } from "./ui/clip-actions";
import { createClipList } from "./ui/clip-list";
import { createFrameBatcher } from "./ui/frame-batch";
import { choiceDialog, confirmDialog } from "./ui/dialog";
import { h } from "./ui/dom";
import { exportBlockedReason, openExport } from "./ui/export-dialog";
import { createMic } from "./ui/mic";
import { createModelManager, type ModelManager } from "./ui/model-manager";
import { createModelSelect } from "./ui/model-select";
import { createInfoPanel } from "./ui/panels/info-panel";
import { createModelsPanel } from "./ui/panels/models-panel";
import { createSettingsPanel } from "./ui/panels/settings-panel";
import { createSummaryPanel } from "./ui/panels/summary-panel";
import { createRecordingController } from "./ui/recording";

function initialModelStates(): Record<ModelId, ModelState> {
  const out = {} as Record<ModelId, ModelState>;
  for (const id of MODEL_IDS) out[id] = { cached: false, bytes: 0, downloading: null };
  return out;
}

/** Wires the store, engines, queue runner and UI together and mounts the app in `root`. */
export async function startApp(root: HTMLElement): Promise<void> {
  const store: Store<AppState> = createStore<AppState>({
    sessionId: crypto.randomUUID(),
    settings: loadSettings(),
    device: null,
    backend: null,
    clips: [],
    runs: {},
    entries: [],
    recording: false,
    level: 0,
    elapsedMs: 0,
    modelStates: initialModelStates(),
    storage: null,
    webSpeechSupported: isWebSpeechSupported(),
    liveText: "",
    liveError: null,
    // Busy until start-up has finished.
    micBusy: true,
    playingClipId: null,
    queueRunning: false,
  });

  const status = h("p", { class: "status-line", role: "status", "aria-live": "polite" });
  const announce = (message: string): void => {
    // Clearing first makes screen readers repeat an identical message.
    status.textContent = "";
    requestAnimationFrame(() => {
      status.textContent = message;
    });
  };

  const engine = new WhisperEngine();
  /** Clips deleted in this session; late runner output for them is dropped. */
  const deleted = new Set<string>();
  const device = (): DeviceInfo => {
    const d = store.get().device;
    if (!d) throw new Error("Device information is not ready");
    return d;
  };
  const models: ModelManager = createModelManager({ store, engine, runner: () => runner, announce });

  async function addEntry(entry: LogEntry): Promise<number | null> {
    if (deleted.has(entry.clipId)) return null;
    const clip = store.get().clips.find((c) => c.id === entry.clipId);
    const e = clip ? syncWithClip(entry, clip) : entry;
    const key = await db.addEntry(e);
    store.set((s) => ({ entries: [...s.entries, { key, entry: e }] }));
    return key;
  }

  const runner = new QueueRunner({
    engine,
    sessionId: store.get().sessionId,
    device,
    backend: () => store.get().backend?.backend ?? "wasm",
    settings: () => store.get().settings,
    isRecording: () => store.get().recording,
    isCached: (id) => models.isCached(id),
    confirmDownload: async (id) => {
      const entry = getEntry(id);
      // A modal dialog must not open over a recording in progress.
      if (store.get().recording) {
        announce(`${entry.label} is not stored on this device. You will be asked to download it when recording stops.`);
        await waitUntil(store, (s) => !s.recording);
      }
      const mb = entry.approxSizeMb?.[store.get().backend?.backend ?? "wasm"];
      const ok = await confirmDialog(
        "Download model?",
        `${entry.label} is not stored on this device. Download it now${mb ? ` (about ${mb} MB)` : ""}? Queued runs wait until the download finishes.`,
        "Download",
      );
      if (ok) await models.ensurePersistence();
      else announce(`${entry.label} was not downloaded. Its runs are marked as declined.`);
      return ok;
    },
    store: {
      getClip: async (id) => (deleted.has(id) ? undefined : db.getClip(id)),
      addEntry,
      setInProgress: db.setInProgress,
    },
  });

  /** Interim text arrives per token; it reaches the store at most once per animation frame. */
  const interimRuns = createFrameBatcher<RunState>((queued) => {
    store.set((s) => {
      const runs = { ...s.runs };
      for (const [key, run] of queued) if (!deleted.has(run.clipId)) runs[key] = run;
      return { runs };
    });
  });

  runner.on("run", (run) => {
    if (deleted.has(run.clipId)) return;
    const key = runKey(run.clipId, run.model);
    const current = store.get().runs[key];
    if (run.status === "running" && current?.status === "running") {
      interimRuns.push(key, run);
      return;
    }
    // Any other change applies at once and supersedes queued interim text for the run.
    interimRuns.drop(key);
    store.set((s) => ({ runs: { ...s.runs, [key]: run } }));
    if (run.status === "done" || run.status === "error") {
      const clip = store.get().clips.find((c) => c.id === run.clipId);
      const label = getEntry(run.model).label;
      announce(
        run.status === "done"
          ? `Clip ${clip?.index ?? ""}: ${label} finished.`
          : `Clip ${clip?.index ?? ""}: ${label} failed. ${run.entry?.error?.message ?? ""}`,
      );
    }
  });
  runner.on("start", () => store.set({ queueRunning: true }));
  runner.on("idle", () => {
    store.set({ queueRunning: false });
    announce("All queued runs have finished.");
    void models.refresh();
  });

  function updateSettings(patch: Partial<Settings>): void {
    const settings = { ...store.get().settings, ...patch };
    saveSettings(settings);
    store.set({ settings });
  }

  function toggleModel(id: ModelId): void {
    const selected = store.get().settings.selectedModels;
    const next = selected.includes(id) ? selected.filter((m) => m !== id) : [...selected, id];
    updateSettings({ selectedModels: MODEL_IDS.filter((m) => next.includes(m)) });
  }

  async function saveClip(clip: Clip): Promise<void> {
    await db.putClip(clip);
    store.set((s) => ({ clips: [...s.clips, clip] }));
    runner.enqueue(clip, clip.models);
    models.startRunner();
  }

  const recording = createRecordingController({
    store,
    announce,
    device,
    saveClip,
    addEntry: async (e) => {
      await addEntry(e);
    },
  });

  const clipActions = createClipActions({
    store,
    runner,
    announce,
    deleted,
    startRunner: () => models.startRunner(),
  });

  async function clearEverything(): Promise<void> {
    if (store.get().recording) {
      announce("Stop recording before clearing.");
      return;
    }
    const ok = await confirmDialog(
      "Clear all clips and logs?",
      "This deletes every clip and log entry stored on this device. Export first if you need them. Downloaded models are kept.",
      "Clear all",
      { danger: true },
    );
    if (!ok) return;
    for (const c of store.get().clips) {
      deleted.add(c.id);
      runner.remove(c.id);
    }
    clipActions.stopPlayback();
    await db.clearAll();
    store.set({ clips: [], entries: [], runs: {} });
    announce("All clips and logs were cleared.");
    clipsHeading.focus();
  }

  // Layout (spec section 14).
  const panels = {
    models: createModelsPanel(store, {
      download: (id) => void models.download(id),
      remove: (id) => void models.remove(id),
      removeAll: () => void models.removeAll(),
      blockedReason: () => models.blockedReason(),
    }),
    settings: createSettingsPanel(store, updateSettings),
    info: createInfoPanel(store),
    summary: createSummaryPanel(store),
  };
  const navButton = (label: string, onclick: () => void) =>
    h("button", { type: "button", class: "button button-quiet", onclick }, label);
  const clipsHeading = h("h2", { id: "clips-heading", tabindex: -1 }, "Clips");
  const exportButton = navButton("Export", () => void openExport(store, announce));
  const exportHint = h("p", { id: "export-hint", class: "muted header-hint", hidden: true });
  const renderExport = (s: AppState): void => {
    const why = exportBlockedReason(s);
    exportButton.disabled = why !== null;
    if (why === null) exportButton.removeAttribute("aria-describedby");
    else exportButton.setAttribute("aria-describedby", "export-hint");
    exportHint.hidden = why === null;
    exportHint.textContent = why ?? "";
  };
  store.subscribe(renderExport);
  renderExport(store.get());
  root.replaceChildren(
    h(
      "header",
      { class: "app-header" },
      h("h1", null, "Speech-to-Text Comparison"),
      h(
        "nav",
        { "aria-label": "Panels" },
        navButton("Models", () => panels.models.open()),
        navButton("Settings", () => panels.settings.open()),
        navButton("Info", () => panels.info.open()),
        navButton("Summary", () => panels.summary.open()),
        exportButton,
      ),
      exportHint,
    ),
    createModelSelect(store, toggleModel),
    createMic(store, () => recording.toggle()),
    status,
    h(
      "section",
      { class: "clips", "aria-labelledby": "clips-heading" },
      h(
        "div",
        { class: "clips-header" },
        clipsHeading,
        h("button", { type: "button", class: "button button-danger", onclick: () => void clearEverything() }, "Clear all"),
      ),
      createClipList(store, clipActions.actions),
    ),
  );
  clipActions.setFallbackFocus(clipsHeading);

  // Start-up: device, backend, crash recovery, then restore or clear an earlier session.
  announce("Preparing.");
  const [deviceInfo, backend] = await Promise.all([getDeviceInfo(), detectBackend()]);
  store.set({ device: deviceInfo, backend });
  const recovered = await db.recoverCrash(deviceInfo);
  const clips = await db.listClips();
  let restored = clips.length > 0;
  if (clips.length > 0) {
    const choice = await choiceDialog(
      "Previous session found",
      `${clips.length} ${clips.length === 1 ? "clip" : "clips"} from an earlier session are stored on this device. Restore them, or clear all clips and logs.`,
      [
        { value: "restore", label: "Restore", primary: true },
        { value: "clear", label: "Clear all", danger: true },
      ],
      null,
    );
    // Escape keeps the data: restoring is the safe default.
    if (choice === "clear") {
      await db.clearAll();
      restored = false;
    }
  }
  if (restored) {
    store.set({ clips: await db.listClips(), entries: await db.listEntries() });
  }
  store.set({ micBusy: false });
  if (import.meta.env.DEV) {
    const { registerDebugHook } = await import("./dev/debug-hook");
    registerDebugHook(store, saveClip);
  }
  if (recovered && restored) {
    announce(`A ${getEntry(recovered.model).label} run was interrupted when the page closed. It is logged as a crash.`);
  } else {
    const n = clips.length;
    announce(restored ? `${n} ${n === 1 ? "clip" : "clips"} restored. Ready to record.` : "Ready to record.");
  }
  await models.refresh();
}
