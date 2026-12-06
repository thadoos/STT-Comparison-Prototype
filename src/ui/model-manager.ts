import { requestPersistence, storageEstimate } from "../device/device-info";
import type { WhisperEngine } from "../engines/whisper/whisper-engine";
import { CATALOGUE, getEntry, selectDtype } from "../models/catalogue";
import { cachedState, deleteAllModels, deleteModel } from "../models/cache";
import type { QueueRunner } from "../queue/runner";
import type { AppState, Store } from "../state/store";
import type { ModelId } from "../types";
import { confirmDialog } from "./dialog";

const LOCAL_MODELS = CATALOGUE.filter((e) => e.mode === "replay").map((e) => e.id);
/** Smallest progress change that updates the state during a download. */
const PROGRESS_STEP = 0.01;

export interface ModelManagerDeps {
  store: Store<AppState>;
  engine: WhisperEngine;
  /** A getter: the runner is created after the manager because it uses `isCached`. */
  runner(): QueueRunner;
  announce(message: string): void;
}

export interface ModelManager {
  refresh(): Promise<void>;
  isCached(id: ModelId): Promise<boolean>;
  /** Asks for persistent storage once, on the first download. */
  ensurePersistence(): Promise<void>;
  /** Starts the runner, or defers it until a panel download or deletion, or a Live session, finishes. */
  startRunner(): void;
  blockedReason(): string | null;
  /** Why the backend setting cannot change now (recording, queue, Live, or a model download or deletion), or null. */
  backendBlockedReason(): string | null;
  download(id: ModelId): Promise<void>;
  remove(id: ModelId): Promise<void>;
  removeAll(): Promise<void>;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Model manager actions (spec section 10) and cache state in the store. */
export function createModelManager(deps: ModelManagerDeps): ModelManager {
  const { store, engine, announce } = deps;
  /** Why model actions and the runner are held: a panel download or deletion in progress. */
  let lock: string | null = null;
  let startWhenFree = false;
  let persistenceRequested = false;

  /** A deferred start waits for both the lock and Live to be free. */
  const startIfFree = (): void => {
    if (!startWhenFree || lock !== null || store.get().liveActive) return;
    startWhenFree = false;
    deps.runner().start();
  };
  store.subscribe((s) => {
    if (!s.liveActive) startIfFree();
  });

  const dtypeOf = (id: ModelId): Record<string, string> => {
    const b = store.get().backend;
    return selectDtype(id, b?.backend ?? "wasm", b?.hasShaderF16 ?? false);
  };

  function setDownloading(id: ModelId, value: number | null): void {
    store.set((s) => ({ modelStates: { ...s.modelStates, [id]: { ...s.modelStates[id], downloading: value } } }));
  }

  /**
   * Runs a panel download or deletion while holding the lock, so the runner cannot start
   * meanwhile; a deferred start runs once the lock is released.
   */
  async function withLock(reason: string, fn: () => Promise<void>): Promise<void> {
    lock = reason;
    try {
      await fn();
    } finally {
      lock = null;
      try {
        await manager.refresh();
      } finally {
        startIfFree();
      }
    }
  }

  /** A model deleted from the cache must not stay loaded, or its next load would not be cold. */
  async function unloadIf(match: (id: ModelId) => boolean): Promise<void> {
    const loaded = engine.loadedModel;
    if (loaded !== null && match(loaded)) await engine.unload();
  }

  const manager: ModelManager = {
    async refresh() {
      const results = await Promise.all(LOCAL_MODELS.map(async (id) => [id, await cachedState(id, dtypeOf(id))] as const));
      const storage = await storageEstimate();
      store.set((s) => {
        const modelStates = { ...s.modelStates };
        for (const [id, r] of results) modelStates[id] = { ...modelStates[id], cached: r.cached, bytes: r.bytes };
        return { modelStates, storage };
      });
    },

    async isCached(id) {
      return (await cachedState(id, dtypeOf(id))).cached;
    },

    async ensurePersistence() {
      if (persistenceRequested) return;
      persistenceRequested = true;
      const persisted = await requestPersistence();
      store.set((s) => (s.device ? { device: { ...s.device, storagePersisted: persisted } } : {}));
    },

    startRunner() {
      if (lock !== null || store.get().liveActive) startWhenFree = true;
      else deps.runner().start();
    },

    blockedReason() {
      if (deps.runner().isRunning) return "Models cannot be downloaded or deleted while the queue is running.";
      if (store.get().liveActive) return "Models cannot be downloaded or deleted while Live is running.";
      return lock;
    },

    backendBlockedReason() {
      if (store.get().recording) return "The backend cannot be changed while recording.";
      if (deps.runner().isRunning) return "The backend cannot be changed while the queue is running.";
      if (store.get().liveActive) return "The backend cannot be changed while Live is running.";
      return lock === null ? null : `${lock} The backend cannot be changed until it finishes.`;
    },

    async download(id) {
      if (manager.blockedReason() !== null) return;
      const label = getEntry(id).label;
      await withLock(`${label} is downloading.`, async () => {
        setDownloading(id, 0);
        announce(`Downloading ${label}.`);
        try {
          await manager.ensurePersistence();
          let last = 0;
          await engine.load(id, (loaded, total) => {
            const p = total > 0 ? Math.min(1, loaded / total) : 0;
            if (p - last < PROGRESS_STEP && p < 1) return;
            last = p;
            setDownloading(id, p);
          });
          await engine.unload();
          announce(`${label} downloaded.`);
        } catch (err) {
          announce(`${label} could not be downloaded. ${errorText(err)}`);
        } finally {
          setDownloading(id, null);
        }
      });
    },

    async remove(id) {
      if (manager.blockedReason() !== null) return;
      const label = getEntry(id).label;
      const ok = await confirmDialog(
        "Delete model?",
        `Delete ${label} from this device? You can download it again later.`,
        "Delete",
        { danger: true },
      );
      // The queue may have started while the dialog was open.
      if (!ok || manager.blockedReason() !== null) return;
      await withLock(`${label} is being deleted.`, async () => {
        try {
          await deleteModel(id);
          await unloadIf((m) => m === id);
          announce(`${label} deleted.`);
        } catch (err) {
          announce(`${label} could not be deleted. ${errorText(err)}`);
        }
      });
    },

    async removeAll() {
      if (manager.blockedReason() !== null) return;
      const ok = await confirmDialog(
        "Delete all models?",
        "Delete every downloaded model from this device? You can download them again later.",
        "Delete all",
        { danger: true },
      );
      if (!ok || manager.blockedReason() !== null) return;
      await withLock("Models are being deleted.", async () => {
        try {
          await deleteAllModels();
          await unloadIf(() => true);
          announce("All models deleted.");
        } catch (err) {
          announce(`Models could not be deleted. ${errorText(err)}`);
        }
      });
    },
  };
  return manager;
}
