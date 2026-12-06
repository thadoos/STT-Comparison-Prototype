import type { AppState, Store } from "../../state/store";
import type { LocalVariantKey } from "../../types";
import { createPanel, type Panel } from "../dialog";
import { formatBytes, h, setChildren } from "../dom";
import { createManageMode } from "../model-browser/manage-mode";
import { createModelBrowser } from "../model-browser/model-browser";

export interface ModelsPanelActions {
  download(variant: LocalVariantKey): void;
  unqueue(variant: LocalVariantKey): void;
  remove(variant: LocalVariantKey): void;
  removeAll(): void;
  /** Why deletes are unavailable right now, or null if they are available. */
  blockedReason(): string | null;
  /** Why a download cannot be queued right now, or null. Another download does not block it. */
  downloadBlockedReason(): string | null;
}

const REASON_ID = "models-blocked-reason";

/**
 * Model manager (spec section 10): the model browser in manage mode, so models are grouped by
 * family and each has a WebGPU and a WASM variant to download (queued one after another) or delete.
 */
export function createModelsPanel(store: Store<AppState>, actions: ModelsPanelActions): Panel {
  let unsubscribe: (() => void) | null = null;
  const panel = createPanel("Models", {
    onOpen: () => {
      render(store.get());
      unsubscribe = store.subscribe(render);
    },
    onClose: () => {
      unsubscribe?.();
      unsubscribe = null;
    },
  });
  const reason = h("p", { id: REASON_ID, class: "notice notice-warning", hidden: true });
  const browser = createModelBrowser(store, createManageMode(actions, REASON_ID));
  const storage = h("p", { class: "muted" });
  const deleteAll = h(
    "button",
    { type: "button", class: "button button-danger", onclick: () => actions.removeAll() },
    "Delete all models",
  );
  setChildren(
    panel.body,
    h(
      "p",
      null,
      "Models are stored in this browser. Each site address (for example localhost, a tunnel or Netlify) has its own copy. WebGPU and WASM use different model files, so each backend is downloaded and deleted on its own. Downloads queue up and run one at a time; only downloaded models can be chosen on the Record and Live pages.",
    ),
    reason,
    browser,
    h("div", { class: "dialog-actions" }, deleteAll),
    storage,
  );

  let prev: AppState | null = null;
  let prevWhy: string | null = null;
  function render(s: AppState): void {
    // Runner state is not in the store, so the blocked reason is part of the change check.
    const why = actions.blockedReason();
    if (prev && prev.storage === s.storage && prev.device === s.device && prevWhy === why) return;
    prev = s;
    prevWhy = why;
    reason.hidden = why === null;
    reason.textContent = why ?? "";
    deleteAll.disabled = why !== null;
    const persisted = s.device?.storagePersisted
      ? "Storage is persistent."
      : "Storage is not persistent; the browser may clear it when space is low.";
    storage.textContent = s.storage
      ? `Storage used: ${formatBytes(s.storage.usage)} of ${formatBytes(s.storage.quota)} available to this site. ${persisted}`
      : `Storage estimate unavailable. ${persisted}`;
  }

  return panel;
}
