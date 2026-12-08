import { legacyBackend } from "./device/backends";
import { detectBackend, getDeviceInfo } from "./device/device-info";
import { isWebSpeechSupported } from "./engines/web-speech/web-speech-engine";
import { LocalEngine } from "./engines/local/local-engine";
import { syncWithClip } from "./log/entry";
import type { DeviceInfo, LogEntry } from "./log/schema";
import { CATALOGUE } from "./models/catalogue";
import {
  BACKEND_LABELS,
  cleanSelection,
  latestEntryBackends,
  migrateClipModels,
  sortVariants,
  variantShortLabel,
  LOCAL_VARIANT_KEYS,
} from "./models/variant";
import { unprocessedRuns } from "./queue/pending";
import { browserProbeEnv, startResourceProbe } from "./metrics/resource-probe";
import { QueueRunner, type RunState } from "./queue/runner";
import { createStore, legacyOf, runKey, type AppState, type ModelState, type Store } from "./state/store";
import * as db from "./store/db";
import { legacySelectedModels, loadSettings, saveSettings } from "./store/settings";
import type { Clip, ModelId, Settings, VariantKey, LocalVariantKey } from "./types";
import { createClipActions } from "./ui/clip-actions";
import { createClipPage } from "./ui/clip-page";
import { createComparePage } from "./ui/compare-page";
import { createFrameBatcher } from "./ui/frame-batch";
import { createLivePage } from "./ui/live-page";
import { confirmDialog } from "./ui/dialog";
import { h } from "./ui/dom";
import { exportBlockedReason, openExport } from "./ui/export-dialog";
import { openImport } from "./ui/import-flow";
import { createMic } from "./ui/mic";
import { createModelManager, type ModelManager } from "./ui/model-manager";
import { createModelSelect, offeredVariants } from "./ui/model-select";
import { createQueueList } from "./ui/queue-list";
import { createCompareFilterPanel } from "./ui/panels/compare-filter-panel";
import { createInfoPanel } from "./ui/panels/info-panel";
import { createModelsPanel } from "./ui/panels/models-panel";
import { createSettingsPanel } from "./ui/panels/settings-panel";
import { createSummaryPanel } from "./ui/panels/summary-panel";
import { createRecordingController } from "./ui/recording";
import { createScriptPicker } from "./ui/script-picker";
import { liveHash, parseRoute, resultsHash } from "./ui/route";
import { createDeck } from "./script/deck";
import { SCRIPT_SENTENCES } from "./script/sentences";

const APP_TITLE = "Speech-to-Text Comparison";

function initialModelStates(): Record<LocalVariantKey, ModelState> {
  const out = {} as Record<LocalVariantKey, ModelState>;
  for (const k of LOCAL_VARIANT_KEYS) out[k] = { cached: false, bytes: 0, downloading: null, queued: false };
  return out;
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Wires the store, engines, queue runner and UI together and mounts the app in `root`. */
export async function startApp(root: HTMLElement): Promise<void> {
  // Read before anything saves the settings: bare model ids from settings stored before variants.
  const legacySelected: ModelId[] = legacySelectedModels();
  const scriptDeck = createDeck(SCRIPT_SENTENCES);
  const store: Store<AppState> = createStore<AppState>({
    sessionId: crypto.randomUUID(),
    settings: loadSettings(),
    device: null,
    backendDetected: null,
    clips: [],
    runs: {},
    entries: [],
    recording: false,
    level: 0,
    elapsedMs: 0,
    modelStates: initialModelStates(),
    modelStatesReady: false,
    compareFilter: [],
    script: { on: false, sentence: scriptDeck.next() },
    storage: null,
    webSpeechSupported: isWebSpeechSupported(),
    liveText: "",
    liveError: null,
    // Busy until start-up has finished.
    micBusy: true,
    playingClipId: null,
    queueRunning: false,
    liveActive: false,
    liveModel: null,
  });

  const status = h("p", { class: "status-line", role: "status", "aria-live": "polite" });
  const announce = (message: string): void => {
    // Clearing first makes screen readers repeat an identical message.
    status.textContent = "";
    requestAnimationFrame(() => {
      status.textContent = message;
    });
  };

  const engine = new LocalEngine();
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
    settings: () => store.get().settings,
    isRecording: () => store.get().recording,
    isCached: (variant) => models.isCached(variant),
    probe: () => startResourceProbe(browserProbeEnv()),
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
    const key = runKey(run.clipId, run.variant);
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
      const label = variantShortLabel(run.variant);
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

  function toggleModel(key: VariantKey): void {
    const selected = store.get().settings.selectedModels;
    const next = selected.includes(key) ? selected.filter((m) => m !== key) : [...selected, key];
    updateSettings({ selectedModels: sortVariants(next) });
  }

  /**
   * Keeps only offered variants selected (downloaded, on an available backend; Web Speech where
   * supported), once downloads and backends are known. `legacy` adds bare model ids from older
   * settings on the backend this device used before. The cleaned list is saved.
   */
  function cleanSelectedModels(legacy: readonly ModelId[] = []): void {
    const s = store.get();
    if (!s.modelStatesReady || s.backendDetected === null) return;
    const next = cleanSelection(s.settings.selectedModels, legacy, legacyOf(s), offeredVariants(s));
    if (legacy.length > 0 || !sameKeys(next, s.settings.selectedModels)) updateSettings({ selectedModels: next });
  }

  async function saveClip(clip: Clip): Promise<void> {
    await db.putClip(clip);
    store.set((s) => ({ clips: [...s.clips, clip] }));
  }

  /** Queues every replay run that has not happened yet, then starts the runner. */
  function processPending(): void {
    const s = store.get();
    if (s.recording || s.queueRunning || s.liveActive) return;
    const pending = unprocessedRuns(s.clips, s.runs, s.entries, legacyOf(s));
    if (pending.length === 0) return;
    for (const { clip, variants } of pending) runner.enqueue(clip, variants);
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
    nextScriptSentence: () => scriptDeck.next(),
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
      unqueue: (id) => models.unqueue(id),
      remove: (id) => void models.remove(id),
      removeAll: () => void models.removeAll(),
      blockedReason: () => models.blockedReason(),
      downloadBlockedReason: () => models.downloadBlockedReason(),
    }),
    settings: createSettingsPanel(store, updateSettings),
    info: createInfoPanel(store),
    summary: createSummaryPanel(store),
    compareFilter: createCompareFilterPanel(store),
  };
  const compareButton = h("a", { class: "button", href: resultsHash() }, "Compare clips");
  const recordNavLink = h("a", { class: "tab", href: "#/" }, "Record");
  const compareNavLink = h("a", { class: "tab", href: resultsHash() }, "Compare");
  const liveNavLink = h("a", { class: "tab", href: liveHash() }, "Live");
  const navButton = (label: string, onclick: () => void) =>
    h("button", { type: "button", class: "button button-text", onclick }, label);
  const clipsCount = h("span", { class: "count" });
  const clipsHeading = h("h2", { id: "clips-heading", tabindex: -1 }, "Clips ", clipsCount);
  const renderCount = (s: AppState): void => {
    clipsCount.textContent = String(s.clips.length);
  };
  store.subscribe(renderCount);
  renderCount(store.get());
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
  const processButton = h(
    "button",
    { type: "button", class: "button button-primary", onclick: () => processPending() },
    "Process clips",
  );
  const renderProcess = (s: AppState): void => {
    const n = unprocessedRuns(s.clips, s.runs, s.entries, legacyOf(s)).length;
    processButton.textContent = n === 0 ? "Process clips" : `Process ${n} ${n === 1 ? "clip" : "clips"}`;
    processButton.disabled = n === 0 || s.recording || s.queueRunning || s.liveActive;
  };
  store.subscribe(renderProcess);
  renderProcess(store.get());
  const compareHeading = h("h2", { id: "compare-heading", class: "page-title", tabindex: -1 }, "Compare");
  // The pages are created once and stay mounted, so they keep updating while hidden.
  const comparePage = h(
    "section",
    { class: "compare-section", "aria-labelledby": "compare-heading", hidden: true },
    h(
      "div",
      { class: "page-intro" },
      compareHeading,
      h("p", { class: "page-sub" }, "Every clip against every model and backend, for one metric at a time. Select a row to open the clip."),
    ),
    createComparePage(store, { openFilter: () => panels.compareFilter.open() }),
  );
  const clipPage = createClipPage(store, {
    ...clipActions.actions,
    remove: async (clip) => {
      await clipActions.actions.remove(clip);
      // Only leave the page when the delete went through (it can be cancelled).
      if (!store.get().clips.some((c) => c.id === clip.id) && parseRoute(location.hash).page === "clip") {
        location.hash = resultsHash();
      }
    },
  });
  clipPage.element.hidden = true;
  const livePage = createLivePage({ store, engine, models, openModels: () => panels.models.open() });
  const queuePage = h(
    "div",
    { class: "queue-page" },
    h(
      "div",
      { class: "page-intro" },
      h("h2", { class: "page-title" }, "Record"),
      h("p", { class: "page-sub" }, "Pick the models, record a clip, then process the queue to compare what each one heard."),
    ),
    createModelSelect(store, toggleModel, () => panels.models.open()),
    h(
      "div",
      { class: "record-main" },
      h(
        "div",
        { class: "recorder" },
        createScriptPicker(store, {
          setOn: (on) => store.set((st) => ({ script: { ...st.script, on } })),
          next: () => store.set((st) => ({ script: { ...st.script, sentence: scriptDeck.next() } })),
        }),
        createMic(store, () => recording.toggle()),
      ),
      h(
        "section",
        { class: "clips", "aria-labelledby": "clips-heading" },
        h(
          "div",
          { class: "clips-header" },
          clipsHeading,
          h(
            "div",
            { class: "clips-header-actions" },
            processButton,
            compareButton,
            h("button", { type: "button", class: "button button-text button-text-danger", onclick: () => void clearEverything() }, "Clear all"),
          ),
        ),
        createQueueList(store, {
          play: (clip) => clipActions.actions.play(clip),
          remove: (clip) => clipActions.actions.remove(clip),
          setReference: (clip, text) => clipActions.actions.setReference(clip, text),
          useAsReference: (clip, text) => clipActions.actions.useAsReference(clip, text),
          rerunMany: (clips, includeFinished) => clipActions.actions.rerunMany(clips, includeFinished),
        }),
      ),
    ),
  );
  root.replaceChildren(
    h(
      "header",
      { class: "app-header" },
      h(
        "h1",
        { class: "wordmark", "aria-label": APP_TITLE },
        h("span", { class: "wordmark-head" }, "Speech-to-Text"),
        h("span", { class: "wordmark-tail" }, " Comparison"),
      ),
      h("nav", { class: "tabs", "aria-label": "Pages" }, recordNavLink, compareNavLink, liveNavLink),
      h(
        "nav",
        { class: "utility-nav", "aria-label": "Panels" },
        navButton("Models", () => panels.models.open()),
        navButton("Settings", () => panels.settings.open()),
        navButton("Info", () => panels.info.open()),
        navButton("Summary", () => panels.summary.open()),
        exportButton,
        navButton("Import", () => openImport(store, announce, deleted)),
      ),
      exportHint,
    ),
    // Outside the pages so announcements are heard whichever page is showing.
    status,
    queuePage,
    comparePage,
    clipPage.element,
    livePage.element,
  );

  /** The heading of the page that is showing. */
  const currentHeading = (): HTMLElement => {
    const page = parseRoute(location.hash).page;
    if (page === "live") return livePage.heading;
    return page === "clip" ? clipPage.heading : page === "results" ? compareHeading : clipsHeading;
  };
  clipActions.setFallbackFocus(() => currentHeading().focus({ preventScroll: true }));

  const updateTitle = (): void => {
    const route = parseRoute(location.hash);
    const page =
      route.page === "queue"
        ? "Record"
        : route.page === "results"
          ? "Compare"
          : route.page === "live"
            ? "Live"
            : clipPage.title();
    document.title = `${page} - ${APP_TITLE}`;
  };
  store.subscribe(() => {
    if (parseRoute(location.hash).page === "clip") updateTitle();
  });

  /** Shows the page for the current hash. Focus moves to the page heading except on first load. */
  const applyRoute = (moveFocus: boolean): void => {
    const route = parseRoute(location.hash);
    queuePage.hidden = route.page !== "queue";
    comparePage.hidden = route.page !== "results";
    clipPage.element.hidden = route.page !== "clip";
    livePage.element.hidden = route.page !== "live";
    // Leaving the Live page stops a running session and releases the microphone.
    if (route.page !== "live") livePage.leave();
    root.classList.toggle("page-results", route.page !== "queue");
    if (route.page === "clip") clipPage.show(route.clipId);
    recordNavLink.toggleAttribute("aria-current", route.page === "queue");
    if (route.page === "queue") recordNavLink.setAttribute("aria-current", "page");
    const compareCurrent = route.page === "results" || route.page === "clip";
    compareNavLink.toggleAttribute("aria-current", compareCurrent);
    if (compareCurrent) compareNavLink.setAttribute("aria-current", route.page === "results" ? "page" : "true");
    liveNavLink.toggleAttribute("aria-current", route.page === "live");
    if (route.page === "live") liveNavLink.setAttribute("aria-current", "page");
    updateTitle();
    if (moveFocus) {
      currentHeading().focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  };
  window.addEventListener("hashchange", () => applyRoute(true));
  applyRoute(false);

  // Start-up: device, backend, crash recovery, then restore the earlier session.
  announce("Preparing.");
  const [deviceInfo, backend] = await Promise.all([getDeviceInfo(), detectBackend()]);
  store.set({ device: deviceInfo, backendDetected: backend });
  const recovered = await db.recoverCrash(deviceInfo);
  const stored = await db.listClips();
  // Earlier clips and entries are always restored silently.
  const restored = stored.length > 0;
  let clips: Clip[] = stored;
  if (restored) {
    const entries = await db.listEntries();
    // Clips stored before variants name bare models: show them as the variant they ran on (in memory; saved with the next edit).
    const backends = latestEntryBackends(entries.map((e) => e.entry));
    const legacy = legacyBackend(backend);
    clips = stored.map((c) => {
      const models = migrateClipModels(c.models, legacy, backends.get(c.id));
      return sameKeys(models, c.models) ? c : { ...c, models };
    });
    store.set({ clips, entries });
  }
  store.set({ micBusy: false });
  if (import.meta.env.DEV) {
    const { registerDebugHook } = await import("./dev/debug-hook");
    registerDebugHook(store, saveClip);
  }
  if (recovered && restored) {
    const on = recovered.backend === "n/a" ? "" : ` (${BACKEND_LABELS[recovered.backend]})`;
    announce(`A ${CATALOGUE.find((e) => e.id === recovered.model)?.label ?? recovered.model}${on} run was interrupted when the page closed. It is logged as a crash.`);
  } else {
    const n = clips.length;
    announce(restored ? `${n} ${n === 1 ? "clip" : "clips"} restored. Ready to record.` : "Ready to record.");
  }
  await models.refresh();
  cleanSelectedModels(legacySelected);
  // A deleted variant drops out of the selection.
  store.subscribe((s) => {
    if (s.modelStatesReady) cleanSelectedModels();
  });
}
