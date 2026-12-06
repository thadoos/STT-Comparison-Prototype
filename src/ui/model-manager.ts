import { backendUnavailableReason } from "../device/backends";
import { requestPersistence, storageEstimate } from "../device/device-info";
import type { WhisperEngine } from "../engines/whisper/whisper-engine";
import { approxSizeMb, filesToDelete, getEntry, selectDtype } from "../models/catalogue";
import { cachedState, deleteAllModels, deleteFiles } from "../models/cache";
import { BACKEND_LABELS, variantKey, WHISPER_VARIANT_KEYS, whisperVariantOf } from "../models/variant";
import type { QueueRunner } from "../queue/runner";
import type { AppState, Store } from "../state/store";
import type { WhisperVariantKey } from "../types";
import { confirmDialog } from "./dialog";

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
  isCached(variant: WhisperVariantKey): Promise<boolean>;
  /** Asks for persistent storage once, on the first download. */
  ensurePersistence(): Promise<void>;
  /** Starts the runner, or defers it until a panel download or deletion, or a Live session, finishes. */
  startRunner(): void;
  /** Why downloads and deletions are unavailable right now (recording, queue, Live, another download or deletion), or null. */
  blockedReason(): string | null;
  download(variant: WhisperVariantKey): Promise<void>;
  remove(variant: WhisperVariantKey): Promise<void>;
  removeAll(): Promise<void>;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** "Whisper tiny.en (WebGPU)". */
export function variantTitle(variant: WhisperVariantKey): string {
  const v = whisperVariantOf(variant);
  return `${getEntry(v.model).label} (${BACKEND_LABELS[v.backend]})`;
}

/** The variant of the same model on the other backend. */
export function otherVariant(variant: WhisperVariantKey): WhisperVariantKey {
  const v = whisperVariantOf(variant);
  return variantKey(v.model, v.backend === "webgpu" ? "wasm" : "webgpu");
}

/**
 * Files deleting `variant` removes: its own files, except those the other backend's variant of
 * the same model needs while that one stays downloaded.
 */
export function variantDeleteFiles(variant: WhisperVariantKey, otherCached: boolean, hasShaderF16: boolean): string[] {
  const v = whisperVariantOf(variant);
  const o = whisperVariantOf(otherVariant(variant));
  return filesToDelete(
    v.model,
    selectDtype(v.model, v.backend, hasShaderF16),
    otherCached ? selectDtype(o.model, o.backend, hasShaderF16) : null,
  );
}

/** Model manager actions (spec section 10) and per-variant cache state in the store. */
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

  const hasShaderF16 = (): boolean => store.get().backendDetected?.hasShaderF16 ?? false;

  const dtypeOf = (variant: WhisperVariantKey): Record<string, string> => {
    const v = whisperVariantOf(variant);
    return selectDtype(v.model, v.backend, hasShaderF16());
  };

  function setDownloading(variant: WhisperVariantKey, value: number | null): void {
    store.set((s) => ({ modelStates: { ...s.modelStates, [variant]: { ...s.modelStates[variant], downloading: value } } }));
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

  /** A variant deleted from the cache must not stay loaded, or its next load would not be cold. */
  async function unloadIf(match: (variant: WhisperVariantKey) => boolean): Promise<void> {
    const loaded = engine.loadedVariant;
    if (loaded !== null && match(loaded)) await engine.unload();
  }

  const manager: ModelManager = {
    async refresh() {
      const results = await Promise.all(
        WHISPER_VARIANT_KEYS.map(async (k) => {
          const v = whisperVariantOf(k);
          return [k, await cachedState(v.model, dtypeOf(k))] as const;
        }),
      );
      const storage = await storageEstimate();
      store.set((s) => {
        const modelStates = { ...s.modelStates };
        for (const [k, r] of results) modelStates[k] = { ...modelStates[k], cached: r.cached, bytes: r.bytes };
        return { modelStates, storage, modelStatesReady: true };
      });
    },

    async isCached(variant) {
      const v = whisperVariantOf(variant);
      return (await cachedState(v.model, dtypeOf(variant))).cached;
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
      if (store.get().recording) return "Models cannot be downloaded or deleted while recording.";
      if (deps.runner().isRunning) return "Models cannot be downloaded or deleted while the queue is running.";
      if (store.get().liveActive) return "Models cannot be downloaded or deleted while Live is running.";
      return lock;
    },

    async download(variant) {
      if (manager.blockedReason() !== null) return;
      const v = whisperVariantOf(variant);
      const label = variantTitle(variant);
      const unavailable = backendUnavailableReason(store.get().backendDetected, v.backend);
      if (unavailable !== null) {
        announce(`${label} cannot be downloaded. ${unavailable}.`);
        return;
      }
      const mb = approxSizeMb(v.model, v.backend, hasShaderF16());
      const ok = await confirmDialog(
        "Download model?",
        `Download ${label} to this device${mb ? ` (about ${mb} MB)` : ""}? WebGPU and WASM use different model files, so each is downloaded separately.`,
        "Download",
      );
      // The queue may have started while the dialog was open.
      if (!ok || manager.blockedReason() !== null) return;
      await withLock(`${label} is downloading.`, async () => {
        setDownloading(variant, 0);
        announce(`Downloading ${label}.`);
        try {
          await manager.ensurePersistence();
          let last = 0;
          await engine.load(v, (loaded, total) => {
            const p = total > 0 ? Math.min(1, loaded / total) : 0;
            if (p - last < PROGRESS_STEP && p < 1) return;
            last = p;
            setDownloading(variant, p);
          });
          await engine.unload();
          announce(`${label} downloaded.`);
        } catch (err) {
          announce(`${label} could not be downloaded. ${errorText(err)}`);
        } finally {
          setDownloading(variant, null);
        }
      });
    },

    async remove(variant) {
      if (manager.blockedReason() !== null) return;
      const label = variantTitle(variant);
      const ok = await confirmDialog(
        "Delete model?",
        `Delete ${label} from this device? Files the other backend still uses are kept. You can download it again later.`,
        "Delete",
        { danger: true },
      );
      if (!ok || manager.blockedReason() !== null) return;
      await withLock(`${label} is being deleted.`, async () => {
        try {
          const otherCached = await manager.isCached(otherVariant(variant));
          await deleteFiles(whisperVariantOf(variant).model, variantDeleteFiles(variant, otherCached, hasShaderF16()));
          await unloadIf((m) => m === variant);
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
        "Delete every downloaded model, for both WebGPU and WASM, from this device? You can download them again later.",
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
