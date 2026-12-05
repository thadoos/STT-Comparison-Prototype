import { CATALOGUE } from "../../models/catalogue";
import type { AppState, Store } from "../../state/store";
import type { ModelId } from "../../types";
import { createPanel, type Panel } from "../dialog";
import { formatBytes, h, setChildren } from "../dom";

export interface ModelsPanelActions {
  download(id: ModelId): void;
  remove(id: ModelId): void;
  removeAll(): void;
  /** Why downloads and deletes are unavailable right now, or null if they are available. */
  blockedReason(): string | null;
}

const LOCAL = CATALOGUE.filter((e) => e.mode === "replay");

/** Model manager (spec section 10). */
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
  const reasonId = "models-blocked-reason";
  const reason = h("p", { id: reasonId, class: "notice notice-warning", hidden: true });
  const list = h("ul", { class: "model-list" });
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
      "Models are stored in this browser. Each site address (for example localhost, a tunnel or Netlify) has its own copy.",
    ),
    reason,
    list,
    h("div", { class: "dialog-actions" }, deleteAll),
    storage,
  );

  let prev: AppState | null = null;
  let prevWhy: string | null = null;
  function render(s: AppState): void {
    // Runner state is not in the store, so the blocked reason is part of the change check.
    const why = actions.blockedReason();
    if (
      prev &&
      prev.modelStates === s.modelStates &&
      prev.storage === s.storage &&
      prev.backend === s.backend &&
      prev.device === s.device &&
      prevWhy === why
    ) {
      return;
    }
    prev = s;
    prevWhy = why;
    const blocked = why !== null;
    reason.hidden = !blocked;
    reason.textContent = why ?? "";
    deleteAll.disabled = blocked;
    const focusedKey = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    const backend = s.backend?.backend ?? "wasm";
    list.replaceChildren(
      ...LOCAL.map((entry) => {
        const st = s.modelStates[entry.id];
        const approx = entry.approxSizeMb ? `about ${entry.approxSizeMb[backend]} MB` : "";
        let state: string;
        if (st.downloading !== null) state = `Downloading ${Math.round(st.downloading * 100)}%`;
        else if (st.cached) state = `Downloaded, ${formatBytes(st.bytes)}`;
        else state = `Not downloaded, ${approx}`;
        const progress =
          st.downloading !== null
            ? h("progress", { max: 1, value: st.downloading, "aria-label": `${entry.label} download progress` })
            : null;
        const button = (key: string, label: string, disabled: boolean, onclick: () => void, danger = false) =>
          h(
            "button",
            {
              type: "button",
              class: `button${danger ? " button-danger" : ""}`,
              "data-key": `${key}:${entry.id}`,
              "aria-label": `${label} ${entry.label}`,
              "aria-describedby": blocked ? reasonId : null,
              disabled: blocked || disabled,
              onclick,
            },
            label,
          );
        return h(
          "li",
          { class: "model-item" },
          h(
            "div",
            { class: "model-info" },
            h("span", { class: "model-name" }, entry.label),
            h("span", { class: "muted" }, state),
            progress,
          ),
          h(
            "div",
            { class: "model-actions" },
            button("download", "Download", st.cached || st.downloading !== null, () => actions.download(entry.id)),
            button("delete", "Delete", !st.cached || st.downloading !== null, () => actions.remove(entry.id), true),
          ),
        );
      }),
    );
    const persisted = s.device?.storagePersisted
      ? "Storage is persistent."
      : "Storage is not persistent; the browser may clear it when space is low.";
    storage.textContent = s.storage
      ? `Storage used: ${formatBytes(s.storage.usage)} of ${formatBytes(s.storage.quota)} available to this site. ${persisted}`
      : `Storage estimate unavailable. ${persisted}`;
    if (focusedKey) list.querySelector<HTMLElement>(`[data-key="${focusedKey}"]`)?.focus();
  }

  return panel;
}
